"""Import HearthAway website activity. Run with --apply to commit changes."""
import argparse
from hashlib import sha256
from collections import Counter
from datetime import datetime, timezone
import json
import os
import re
import secrets
import time
from uuid import UUID


def rows(kind):
    # JSONB preserves the export contract without a project-wide API key.
    import psycopg
    with psycopg.connect(os.environ["WEBSITE_SUPABASE_DSN"], connect_timeout=15,
                         sslmode="verify-full", sslrootcert=os.environ["WEBSITE_SUPABASE_CA_CERT"]) as connection:
        connection.read_only = True
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT jsonb_build_object(
                    'kind', kind, 'source_id', source_id,
                    'account_id', account_id, 'updated_at', updated_at,
                    'details', details)
                FROM public.erp_student_activity
                WHERE kind = %s ORDER BY source_id
            """, (kind,))
            for (row,) in cursor:
                yield row


def excluded_accounts(raw):
    return {str(UUID(value.strip())) for value in raw.split(",") if value.strip()}


def identity(data):
    return ((data.get("email") or "").strip().casefold(), re.sub(r"\D", "", str(data.get("phone") or "")))


def match(contact, leads, account, firebase_uid=None):
    email, phone = identity(contact)
    if firebase_uid and not email:
        return "review", None
    hits = []
    for lead in leads:
        other_email, other_phone = identity(lead)
        linked = account and lead.get("websiteAccountId") == account
        uid_linked = firebase_uid and lead.get("firebaseUid") == firebase_uid
        if linked or uid_linked or (email and email == other_email) or (phone and phone == other_phone):
            if ((lead.get("websiteAccountId") and account and lead["websiteAccountId"] != account)
                    or (lead.get("firebaseUid") and firebase_uid and lead["firebaseUid"] != firebase_uid)):
                return "review", None
            if (linked or uid_linked) and firebase_uid and other_email and other_email != email:
                return "review", None
            if not linked and not uid_linked and (
                    not email or email != other_email
                    or (phone and other_phone and phone != other_phone)
                    or (not firebase_uid and not (phone and other_phone))):
                return "review", None
            if lead.get("archivalStatus") in ("Archived", "Flagged For Archival") or lead.get("isTestRecord"):
                return "review", None
            hits.append(lead)
    if len(hits) > 1 or (not hits and not (email or phone)):
        return "review", None
    return ("linked", hits[0]) if hits else ("new", None)


def resolve_activity(contact, account, profiles, leads, previous):
    # A guest who shares a profile identifier has not proved account ownership.
    if not account:
        email, phone = identity(contact)
        for profile in profiles.values():
            profile_email, profile_phone = identity(profile)
            if (email and email == profile_email) or (phone and phone == profile_phone):
                return "review", None
    elif account not in profiles:
        return "review", None

    firebase_uid = profiles.get(account, {}).get("firebase_uid") if account else None
    if firebase_uid and identity(contact)[0] != identity(profiles[account])[0]:
        return "review", None
    if firebase_uid:
        # An authenticated enquiry may supply a different callback number. Never
        # let it bypass a conflicting match on the original account phone.
        baseline, original = match(profiles[account], leads, account, firebase_uid)
        if baseline == "review":
            return "review", None
    state, lead = match(contact, leads, account, firebase_uid)
    if firebase_uid and original and (not lead or original["id"] != lead["id"]):
        return "review", None
    if previous and (not lead or lead["id"] != previous):
        return "review", None
    return state, lead


def import_all(db, apply, excluded=()):
    from google.cloud import firestore
    profiles = {}
    profile_versions = {}
    totals = Counter()
    # Keep the dry run consistent with the order of writes within an import.
    simulated = [] if apply else [dict(s.to_dict(), id=s.id) for s in db.collection("students").stream()]
    archived = [dict(s.to_dict(), id=s.id, archivalStatus="Archived")
                for s in db.collection("archivedStudents").stream()]
    lock = db.document("leadOperations/intake")

    def persist(tx, row):
        kind, source, account = row["kind"], row["source_id"], row["account_id"]
        details = row["details"]
        ref = db.collection("websiteContacts" if kind == "profile" else "websiteActivity").document(kind + "-" + source)
        current = ref.get(transaction=tx).to_dict() or {}
        version = profile_versions.get(account)
        if (current.get("source") == row and current.get("state") != "review"
                and current.get("profileVersion") == version):
            return "current"
        if kind == "profile" and not details.get("firebase_uid"):
            if apply:
                tx.set(ref, {"source": row, "state": "contact", "profileVersion": version})
            return "contact"
        if apply:
            lock.get(transaction=tx)
        profile = profiles.get(account, {})
        contact = {**profile, **{k: v for k, v in details.items() if v}}
        firebase_uid = profile.get("firebase_uid")
        collection = db.collection("students")
        previous = current.get("leadId") or current.get("previousLeadId")
        leads = simulated
        if apply:
            leads = [dict(s.to_dict(), id=s.id) for s in collection.stream(transaction=tx)]
        state, lead = resolve_activity(contact, account, profiles, leads + archived, previous)
        # Reserve both directions in the same transaction as the lead write.
        # A missing/archived lead must not free its public account for reuse.
        reservations = []
        if firebase_uid and apply:
            for kind_key, value in (("uid", firebase_uid), ("account", account),
                                    ("email", identity(profile)[0])):
                index = db.document("websiteIdentity/" + kind_key + "-" + sha256(value.encode()).hexdigest())
                bound = index.get(transaction=tx).to_dict()
                if bound and (not lead or bound.get("leadId") != lead["id"]
                              or bound.get("firebaseUid") != firebase_uid
                              or bound.get("websiteAccountId") != account):
                    state, lead = "review", None
                reservations.append(index)
        lead_id = lead["id"] if lead else None
        if state == "new":
            lead_ref = collection.document()
            lead_id = lead_ref.id
            used = {item.get("studentId") for item in leads}
            year = datetime.now(timezone.utc).year
            while True:
                number = f"HA-{year}-{100000 + secrets.randbelow(900000)}"
                if number not in used:
                    break
            first, last = contact.get("first_name") or "", contact.get("last_name") or ""
            created = details.get("created_at") or row["updated_at"]
            lead = dict(id=lead_id, studentId=number, firstName=first, lastName=last,
                        fullName=" ".join(filter(None, [first,last])) or contact.get("email") or contact.get("phone"),
                        email=contact.get("email") or "", phone=contact.get("phone") or "",
                        whatsApp=contact.get("phone") or "", leadSource="Website", partnerId="direct",
                        destinationCountry=contact.get("country") or "", destinationCity=contact.get("city") or "",
                        university=contact.get("university") or "", accommodationPreference=contact.get("accommodation_preference") or "",
                        course="", intake="", nationality="", currentCountry="", moveInDate="", moveOutDate="",
                        budget=0, currency="GBP", preferredRoom="", occupants=1, passportStatus="Pending Verification",
                        accommodationStatus="Requirement Pending", bookingStatus="Not Started",
                        moveInStatus="Upcoming", commissionStatus="Pending", salesOwnerId="", leadOwnerId="",
                        leadOwnerName="Unassigned", salesOwnerName="Unassigned", partnerName="Direct",
                        pipelineStage="New", priority="Medium", leadStatus="New", archivalStatus="Active",
                        createdAt=created, updatedAt=created, notes=details.get("message") or "")
            if apply:
                tx.create(lead_ref, lead)
            else:
                simulated.append(lead)
        # A login may precede the first enquiry. Fill empty website fields only.
        additions = {}
        if lead and firebase_uid and lead.get("leadSource") == "Website":
            for source_key, field in (("phone", "phone"), ("first_name", "firstName"), ("last_name", "lastName"),
                                      ("city", "destinationCity"), ("university", "university")):
                if contact.get(source_key) and not lead.get(field):
                    additions[field] = contact[source_key]
            if additions.get("firstName") and lead.get("fullName") == lead.get("email"):
                additions["fullName"] = " ".join(filter(None, [additions["firstName"], additions.get("lastName")]))
        if not apply and lead and account:
            lead.update(additions)
            lead["websiteAccountId"] = account
            if firebase_uid:
                lead["firebaseUid"] = firebase_uid
        if apply:
            if lead_id and firebase_uid:
                for index in reservations:
                    tx.set(index, {"leadId": lead_id, "studentId": lead["studentId"],
                                   "firebaseUid": firebase_uid, "websiteAccountId": account})
                # One current snapshot per website account, including after the last unsave.
                rooms = profile.get("saved_rooms", [])
                snapshot = "website-saved-" + account
                tx.set(db.collection("activities").document(snapshot), {
                    "id": snapshot, "activityId": snapshot, "studentId": lead["studentId"],
                    "leadDocumentId": lead_id, "activityType": "Website saved rooms",
                    "timestamp": datetime.now(timezone.utc).strftime("%d %b %Y, %H:%M"),
                    "performedBy": {"userId": "website-sync", "name": "HearthAway website", "role": "system"},
                    "description": ("Saved rooms: " + ", ".join(rooms)) if rooms else "No rooms currently saved.",
                })
            if lead_id and kind != "profile":
                activity_id = f"website-{kind}-{source}"
                labels = ("enquiry_type", "room_slug", "status", "country", "city", "university",
                          "move_in_window", "stay_duration", "budget_range", "accommodation_preference",
                          "priorities", "message")
                description = "\n".join(f"{k.replace('_', ' ').title()}: {details[k]}" for k in labels if details.get(k))
                timestamp = datetime.fromisoformat(details["created_at"].replace("Z", "+00:00"))
                tx.set(db.collection("activities").document(activity_id), {
                    "id": activity_id, "activityId": activity_id, "studentId": lead["studentId"],
                    "leadDocumentId": lead_id, "timestamp": timestamp.strftime("%d %b %Y, %H:%M"),
                    "performedBy": {"userId": "website-sync", "name": "HearthAway website", "role": "system"},
                    "activityType": f"Website {kind}", "description": description,
                })
            if lead_id and account:
                fields = {"websiteAccountId": account, **additions}
                if firebase_uid:
                    fields["firebaseUid"] = firebase_uid
                tx.set(collection.document(lead_id), fields, merge=True)
            if state == "new" or (state == "linked" and account):
                tx.set(lock, {"updatedAt": firestore.SERVER_TIMESTAMP}, merge=True)
            tx.set(ref, {"source": row, "state": state, "leadId": lead_id,
                         "profileVersion": version,
                         "previousLeadId": previous if state == "review" else None})
        return state

    write_row = firestore.transactional(persist)
    def commit_row(row):
        # Synchronized Firestore retries can keep taking the same read locks.
        # Restart the entire transaction with jitter after a contention abort.
        for attempt in range(8):
            try:
                return write_row(db.transaction(max_attempts=1), row)
            except ValueError as error:
                from google.api_core.exceptions import Aborted
                if attempt == 7 or not isinstance(error.__cause__, Aborted):
                    raise
                time.sleep(secrets.randbelow(1000) / 1000 * min(2 ** attempt, 8))

    for kind in ("profile", "enquiry", "booking"):
        for row in rows(kind):
            if row["account_id"] in excluded:
                totals["excluded_test_account"] += 1
                continue
            if kind == "profile":
                profiles[row["account_id"]] = row["details"]
                profile_versions[row["account_id"]] = row["updated_at"]
            state = commit_row(row) if apply else persist(None, row)
            totals[state] += 1
    print(json.dumps(totals, sort_keys=True))


if __name__ == "__main__":
    from google.cloud import firestore
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with open("firebase-applet-config.json") as f:
        config = json.load(f)
    excluded = excluded_accounts(os.environ["WEBSITE_SYNC_EXCLUDED_ACCOUNT_IDS"])
    if not excluded:
        parser.error("The test-account exclusion list must not be empty")
    import_all(firestore.Client(project=config["projectId"], database=config["firestoreDatabaseId"]), args.apply, excluded)
