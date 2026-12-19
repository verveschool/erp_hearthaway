"""Run against the local Firestore emulator with google-cloud-firestore installed."""
from concurrent.futures import ThreadPoolExecutor
import os
from uuid import uuid4
from unittest.mock import patch
from google.cloud import firestore
import website_sync

if os.getenv('FIRESTORE_EMULATOR_HOST') != '127.0.0.1:48081':
    raise RuntimeError('Use the local CRM emulator')
db = firestore.Client(project='demo-hearthaway-qa')
uid = uuid4().hex
account = str(uuid4())
stamp = '2026-12-19T01:02:03Z'
email = uid + '@example.invalid'

def rows(kind):
    def source(key, **details):
        return dict(kind=kind, source_id=key, account_id=account, updated_at=stamp,
                    details=dict(created_at=stamp, **details))
    if kind == 'profile':
        return [source(account, firebase_uid=uid, email=email)]
    if kind == 'enquiry':
        return [source(uid + str(i), email=email, enquiry_type='Get Matched') for i in range(3)]
    return []

with patch.object(website_sync, 'rows', rows), ThreadPoolExecutor(max_workers=4) as pool:
    list(pool.map(lambda _: website_sync.import_all(db, True), range(4)))
leads = [s for s in db.collection('students').stream() if s.get('firebaseUid') == uid]
assert len(leads) == 1
for i in range(3):
    assert db.document('websiteActivity/enquiry-' + uid + str(i)).get().get('leadId') == leads[0].id
print('Four concurrent imports and three enquiries resolved to one CRM student')
