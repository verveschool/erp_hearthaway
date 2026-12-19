from contextlib import redirect_stdout
from copy import deepcopy
from io import StringIO
from types import SimpleNamespace
from unittest import TestCase, mock
import website_sync as sync


class Store:
    def __init__(self):
        self.docs = {}
    def collection(self, name):
        return SimpleNamespace(
            stream=lambda **kw: [self.document(k) for k in self.docs if k.startswith(name + '/')],
            document=lambda key=None: self.document(name + '/' + (key or str(len(self.docs)))))
    def document(self, key):
        ref = SimpleNamespace(id=key.split('/')[-1], path=key, to_dict=lambda: deepcopy(self.docs.get(key)))
        ref.get = lambda **kw: ref
        return ref
    def transaction(self, **kwargs):
        return self
    def create(self, ref, data):
        assert ref.path not in self.docs
        self.set(ref, data)
    def set(self, ref, data, merge=False):
        self.docs[ref.path] = {**(self.docs.get(ref.path,{}) if merge else {}), **deepcopy(data)}


class Replay(TestCase):
    def setUp(self):
        self.store = Store()
        self.profile = dict(email='test@example.invalid', firebase_uid='uid', saved_rooms=['a','b'])
        def row(kind, key, **details):
            stamp = '2026-12-19T01:02:03Z'
            return dict(kind=kind, source_id=key, account_id='account', updated_at=stamp,
                        details=dict(created_at=stamp,**details))
        self.rows = dict(profile=[row('profile','account',**self.profile)],
                         enquiry=[row('enquiry','chat',email='TEST@example.invalid',phone='+44 123456789'),
                                  row('enquiry','match',email='test@example.invalid',phone='44123456789')],
                         booking=[row('booking','booking',room_slug='a')])
    def run_sync(self, excluded=()):
        fs = SimpleNamespace(transactional=lambda f:f, SERVER_TIMESTAMP='now')
        with mock.patch.dict('sys.modules', {'google.cloud': SimpleNamespace(firestore=fs), 'google':SimpleNamespace()}), \
             mock.patch.object(sync,'rows',side_effect=self.rows.get), redirect_stdout(StringIO()):
            sync.import_all(self.store,True,excluded)
    def test_excluded_account_never_creates_records(self):
        self.run_sync(excluded={"account"})
        self.assertEqual(self.store.docs, {})

    def test_uuid_exclusion_parser(self):
        self.assertEqual(sync.excluded_accounts("00000000-0000-4000-8000-000000000000, "), {"00000000-0000-4000-8000-000000000000"})
        with self.assertRaises(ValueError):
            sync.excluded_accounts("not-a-uuid")

    def test_replay_and_unsave(self):
        self.run_sync()
        before=deepcopy(self.store.docs)
        self.run_sync()
        self.assertEqual(self.store.docs,before)
        leads=list(self.store.collection('students').stream())
        self.assertEqual(len(leads),1)
        self.assertEqual(leads[0].to_dict()['firebaseUid'],'uid')
        self.assertEqual(leads[0].to_dict()['phone'],'+44 123456789')
        self.assertEqual(leads[0].to_dict()['websiteAccountId'],'account')
        self.assertEqual(len(list(self.store.collection('activities').stream())),4)
        self.rows['profile'][0]['details']['saved_rooms']=[]
        self.run_sync()
        self.assertEqual(self.store.docs['activities/website-saved-account']['description'],'No rooms currently saved.')
    def test_verified_email_only_and_tombstone(self):
        self.store.docs['students/old'] = dict(studentId='old', email=' TEST@example.invalid ')
        self.run_sync()
        self.assertEqual(self.store.docs['students/old']['firebaseUid'], 'uid')
        self.assertEqual(len(list(self.store.collection('websiteIdentity').stream())), 3)
        del self.store.docs['students/old']
        self.rows['profile'][0]['details']['saved_rooms'] = []
        self.run_sync()
        self.assertEqual(self.store.docs['websiteContacts/profile-account']['state'], 'review')
        self.assertFalse(list(self.store.collection('students').stream()))

    def test_existing_lead_keeps_owner(self):
        self.store.docs['students/original']=dict(studentId='old',email=self.profile['email'],phone='44123456789',leadOwnerId='owner')
        self.run_sync()
        self.run_sync()
        self.assertEqual(len(list(self.store.collection('students').stream())),1)
        self.assertEqual(self.store.docs['students/original']['leadOwnerId'],'owner')
        self.assertEqual(self.store.docs['students/original']['firebaseUid'],'uid')
    def test_conflicting_uid_or_multiple_leads(self):
        for i in range(2):
            self.store.docs['students/'+str(i)]=dict(studentId=str(i),email=self.profile['email'],phone='44123456789',firebaseUid='different')
        self.run_sync()
        self.assertEqual(len(list(self.store.collection('students').stream())),2)
        self.assertEqual(self.store.docs['websiteActivity/enquiry-chat']['state'],'review')
        self.assertNotIn('activities/website-saved-account',self.store.docs)
