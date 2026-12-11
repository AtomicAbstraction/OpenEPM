"""Actual directory/access owners over an inert relational seam, no native DB.

The seam models the emitted PostgreSQL row operations, including the original
delete/reinsert failure. Concurrency cases model a committed cutoff visible to
ON CONFLICT; real row-lock interleavings require native qualification.
"""
from copy import deepcopy
import unittest
from unittest import mock

from epm_core.postgres_access import AccessDenied, PostgresAccessChecker, VerifiedIdentity
from epm_core.postgres_identity_directory import PostgresIdentityDirectory


class Result:
    def __init__(self, row=None):
        self.row = row

    def fetchone(self):
        return self.row


def user(subject="user-1", status="Active", username="alice"):
    return {"subjectId": subject, "username": username,
            "displayName": "Current user", "status": status}


def snapshot(*users):
    return {"users": list(users), "groups": [], "memberships": []}


class Projection:
    def __init__(self):
        self.users = {}
        self.memberships = set()
        self.calls = []
        self.now = 200
        self.revision = 1
        self.before_upsert = None

    def seed(self, subject="user-1", *, issuer="issuer", cutoff=150,
             status="Active", username="alice"):
        self.users[issuer, subject] = dict(status=status, tokens_valid_after=cutoff,
            username=username, display_name="Previous name", principal_digest="a" * 64)

    def execute(self, sql, args=None):
        q = " ".join(sql.split())
        self.calls.append((q, args))
        if q.startswith("SELECT epm.identity_subject_active("):
            issuer, subject, issued_at = args[:3]
            row = self.users.get((issuer, subject))
            return Result({"subject_active": bool(row and row["status"] == "Active"),
                "session_valid": bool(row and issued_at > row["tokens_valid_after"]),
                "groups": []})
        if q.startswith("UPDATE epm.identity_directory_state"):
            self.revision += 1
            return Result({"revision": self.revision})
        if q.startswith("DELETE FROM epm.identity_group_membership_state"):
            self.memberships = {m for m in self.memberships if m[0] != args[0]}
            return Result()
        if q.startswith("DELETE FROM epm.identity_group_directory_state"):
            return Result()
        if q.startswith("DELETE FROM epm.identity_user_directory_state"):
            self.users = {key: value for key, value in self.users.items() if key[0] != args[0]}
            return Result()
        if q.startswith("UPDATE epm.identity_user_directory_state"):
            assert "NOT (subject_id=ANY(%s::text[]))" in q
            assert "tokens_valid_after=greatest(tokens_valid_after," in q
            assert "CASE WHEN status='Active' THEN" in q
            assert "username=NULL,display_name=NULL" in q and "principal_digest=NULL" in q
            _, issuer, present = args
            for (row_issuer, subject), row in self.users.items():
                if row_issuer == issuer and subject not in present:
                    row["tokens_valid_after"] = max(row["tokens_valid_after"],
                        self.now if row["status"] == "Active" else 0)
                    row.update(status="Inactive", username=None,
                        display_name=None, principal_digest=None)
            return Result()
        if q.startswith("INSERT INTO epm.identity_user_directory_state"):
            if self.before_upsert:
                callback, self.before_upsert = self.before_upsert, None
                callback(self)
            issuer, _, values = args
            upsert = "ON CONFLICT (issuer,subject_id) DO UPDATE" in q
            if upsert:
                assert "epm.identity_user_directory_state.tokens_valid_after" in q
                assert "CASE WHEN epm.identity_user_directory_state.status='Active'" in q
                assert "AND excluded.status='Inactive'" in q
            for item in values.obj:
                key = (issuer, item["subject_id"])
                existing = self.users.get(key) if upsert else None
                incoming_cutoff = self.now if upsert and item["status"] == "Inactive" else 0
                cutoff = (max(existing["tokens_valid_after"], incoming_cutoff
                    if existing["status"] == "Active" and item["status"] == "Inactive" else 0)
                    if existing else incoming_cutoff)
                self.users[key] = dict(status=item["status"], tokens_valid_after=cutoff,
                    username=item["username"], display_name=item["display_name"],
                    principal_digest=item["principal_digest"])
            return Result()
        raise AssertionError("UNEXPECTED_INERT_QUERY")


class DirectoryReconciliationSessionCutoffTests(unittest.TestCase):
    def setUp(self):
        self.db = Projection()
        self.db.seed()
        self.owner = PostgresIdentityDirectory("inert", directory=object(),
            identity=VerifiedIdentity("issuer", "operator"))
        self.migration = mock.patch.object(self.owner, "_migrate_legacy_group_authority", return_value=0)
        self.migration.start()
        self.addCleanup(self.migration.stop)

    def reconcile(self, *users):
        return self.owner._replace_current_state(self.db, snapshot(*users))

    def current(self, issued_at, subject="user-1", issuer="issuer"):
        return PostgresAccessChecker.current_groups_in_transaction(self.db,
            VerifiedIdentity(issuer, subject, (), issued_at=issued_at))

    def test_reconcile_preserves_revoked_bearer_and_durable_issue_time(self):
        for issued_at in (100, 150):
            with self.assertRaisesRegex(AccessDenied, "^IDENTITY_SESSION_REVOKED$"):
                self.current(issued_at)
        self.reconcile(user())
        self.assertEqual(self.db.users["issuer", "user-1"]["tokens_valid_after"], 150)
        for issued_at in (100, 150):
            with self.assertRaisesRegex(AccessDenied, "^IDENTITY_SESSION_REVOKED$"):
                self.current(issued_at)
        self.assertEqual(self.current(151), ())

    def test_absence_revokes_scrubs_names_and_removes_memberships_without_affecting_other_issuer(self):
        self.db.seed(issuer="other", cutoff=900)
        other = deepcopy(self.db.users["other", "user-1"])
        self.db.memberships = {("issuer", "user-1", "g"), ("other", "user-1", "g")}
        result = self.reconcile()
        self.assertEqual(result["userCount"], 0)
        row = self.db.users["issuer", "user-1"]
        self.assertEqual(row, dict(status="Inactive", tokens_valid_after=200,
            username=None, display_name=None, principal_digest=None))
        self.assertEqual(self.db.memberships, {("other", "user-1", "g")})
        self.assertEqual(self.db.users["other", "user-1"], other)
        with self.assertRaisesRegex(AccessDenied, "^IDENTITY_INACTIVE$"):
            self.current(999)
        self.db.now = 300
        self.reconcile(user())
        with self.assertRaisesRegex(AccessDenied, "^IDENTITY_SESSION_REVOKED$"):
            self.current(200)
        self.assertEqual(self.current(201), ())

    def test_repeated_snapshots_keep_cutoffs_monotonic_without_repeated_revocation(self):
        self.db.seed("inactive", status="Inactive", cutoff=180)
        self.db.seed("missing", cutoff=500)
        self.reconcile(user(), user("inactive", "Inactive"))
        first = {key: row["tokens_valid_after"] for key, row in self.db.users.items()}
        self.db.now = 800
        self.reconcile(user(), user("inactive", "Inactive"))
        self.assertEqual({key: row["tokens_valid_after"] for key, row in self.db.users.items()}, first)
        self.assertEqual(first, {("issuer", "user-1"): 150,
            ("issuer", "inactive"): 180, ("issuer", "missing"): 500})

    def test_distinct_recreated_subject_does_not_inherit_name_or_authority_identity(self):
        self.reconcile(user("different-id", username="alice"))
        self.assertEqual(self.db.users["issuer", "different-id"]["tokens_valid_after"], 0)
        self.assertEqual(self.db.users["issuer", "user-1"]["status"], "Inactive")
        with self.assertRaisesRegex(AccessDenied, "^IDENTITY_INACTIVE$"):
            self.current(999)
        self.assertEqual(self.current(100, subject="different-id"), ())

    def test_inactive_snapshot_fences_old_tokens_and_same_id_return_preserves_cutoff(self):
        self.reconcile(user(status="Inactive"), user("new-inactive", "Inactive"))
        for subject in ("user-1", "new-inactive"):
            self.assertEqual(self.db.users["issuer", subject]["tokens_valid_after"], 200)
        self.reconcile(user(), user("new-inactive"))
        for subject in ("user-1", "new-inactive"):
            with self.assertRaisesRegex(AccessDenied, "^IDENTITY_SESSION_REVOKED$"):
                self.current(200, subject)
            self.assertEqual(self.current(201, subject), ())

    def test_upsert_keeps_cutoff_committed_after_snapshot_and_future_cutoff_on_absence(self):
        def committed_reset(db):
            db.users["issuer", "user-1"]["tokens_valid_after"] = 900
        self.db.before_upsert = committed_reset
        self.reconcile(user())
        self.assertEqual(self.db.users["issuer", "user-1"]["tokens_valid_after"], 900)
        self.reconcile()
        self.assertEqual(self.db.users["issuer", "user-1"]["tokens_valid_after"], 900)
        self.reconcile(user())
        with self.assertRaisesRegex(AccessDenied, "^IDENTITY_SESSION_REVOKED$"):
            self.current(900)

    def test_orphan_membership_refuses_before_any_projection_change(self):
        value = snapshot(user())
        value["groups"] = [{"groupId": "g", "groupName": "finance",
            "displayName": "Finance", "status": "Active"}]
        value["memberships"] = [{"subjectId": "absent", "groupId": "g"}]
        before = deepcopy(self.db.users)
        with self.assertRaisesRegex(ValueError, "^DIRECTORY_SNAPSHOT_INVALID$"):
            self.owner._replace_current_state(self.db, value)
        self.assertEqual(self.db.calls, [])
        self.assertEqual(self.db.users, before)

    def test_snapshot_cannot_supply_or_erase_session_epoch(self):
        for value in (0, 999, None):
            incoming = user()
            incoming["tokensValidAfter"] = value
            with self.assertRaisesRegex(ValueError, "^DIRECTORY_SNAPSHOT_INVALID$"):
                self.reconcile(incoming)
        self.assertEqual(self.db.calls, [])
        self.assertEqual(self.db.users["issuer", "user-1"]["tokens_valid_after"], 150)
