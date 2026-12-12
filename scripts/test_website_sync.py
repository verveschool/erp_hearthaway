import unittest
from website_sync import resolve_activity


class WebsiteMatching(unittest.TestCase):
    def setUp(self):
        self.contact = {"email": "qa@example.invalid", "phone": "+44 7700 900123"}
        self.lead = dict(self.contact, id="old", leadOwnerId="staff", salesOwnerId="sales")

    def test_unverified_guest_profile_overlap(self):
        for field in ("email", "phone"):
            profiles = {"account": {field: self.contact[field]}}
            self.assertEqual(resolve_activity(self.contact, None, profiles, [], None), ("review", None))

    def test_same_guest_matches_on_both_identifiers(self):
        contact = {"email": "QA@example.invalid", "phone": "447700900123"}
        self.assertEqual(resolve_activity(contact, None, {}, [self.lead], None), ("linked", self.lead))
        self.assertEqual(resolve_activity(contact, None, {}, [], None), ("new", None))

    def test_conflicting_or_missing_links_are_held(self):
        for leads in ([], [self.lead, self.lead], [dict(self.lead, isTestRecord=True)],
                      [dict(self.lead, archivalStatus="Archived")], [dict(self.lead, phone="123")],
                      [dict(self.lead, id="different")]):
            self.assertEqual(resolve_activity(self.contact, None, {}, leads, "old"), ("review", None))

    def test_account_booking(self):
        profiles = {"account": self.contact}
        self.assertEqual(resolve_activity(self.contact, "account", {}, [], None), ("review", None))
        self.assertEqual(resolve_activity(self.contact, "account", profiles, [self.lead], None),
                         ("linked", self.lead))
        other = dict(self.lead, websiteAccountId="different")
        self.assertEqual(resolve_activity(self.contact, "account", profiles, [other], "old"), ("review", None))


if __name__ == "__main__":
    unittest.main()
