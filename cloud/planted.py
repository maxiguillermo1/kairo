#!/usr/bin/env python3
"""Puts one fault at a time into a copy of cloud/ and says which the journeys miss.

A fault never touches this folder. `python3 cloud/planted.py` runs them all; a missed one fails it.
A fault that does not build, or whose text is no longer in the code, fails it too: it proved nothing.
"""
import os, pathlib, re, shutil, signal, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SQL = "cloud/supabase/migrations/20261228000000_vault.sql"
ACC, SEAL = "cloud/vault/src/account.rs", "cloud/vault/src/seal.rs"
CARRY = "native/crates/kairo-core/src/carry.rs"
FAULTS = [
    ("any signed-in person reads every account's changes", SQL, "where x.owner = acc.owner and x.seq", "where x.seq"),
    ("a signed-out session still works", SQL, "or not exists (select 1 from auth.sessions s where s.id = sess and s.user_id = who)", ""),
    ("a session with no device goes on", SQL, "    raise exception 'device_not_allowed' using errcode = '42501';\n  end if;\n  return acc;", "    null;\n  end if;\n  return acc;"),
    ("a revoked device goes on", SQL, "if exists (select 1 from vault_private.devices d where d.session_id = sess and d.revoked_at is not null) then", "if false then"),
    ("a later key set replaces the first", SQL, "values (acc.owner, vault_set_keys.key_id, vault_set_keys.recovery) on conflict do nothing;", "values (acc.owner, vault_set_keys.key_id, vault_set_keys.recovery) on conflict (owner) do update set key_id = excluded.key_id, recovery = excluded.recovery;"),
    ("a swapped device key is approved", SQL, " and d.public_key = vault_approve.public_key", ""),
    ("unsealed changes are taken", SQL, "if rules.sealed_only and", "if false and"),
    ("the storage limit is not kept", SQL, "if acc.bytes > rules.max_bytes then", "if false then"),
    ("the same reset clears twice", SQL, "if done is null and generation = acc.generation then", "if true then"),
    ("changes for a cleared history are taken", SQL, "  if generation <> acc.generation then\n    return jsonb_build_object('generation', acc.generation, 'stale', true);\n  end if;\n  if jsonb_typeof", "  if jsonb_typeof"),
    ("an old sign-in may delete the account", SQL, "extract(epoch from now()) - 600", "extract(epoch from now()) - 600000"),
    ("writes do not take turns", SQL, "a.owner = who for update;\n  else", "a.owner = who;\n  else"),
    ("signed-out visitors may call", SQL, "'grant execute on function %s to authenticated'", "'grant execute on function %s to authenticated, anon'"),
    ("tables are open to the API's roles", SQL, "execute format('revoke all on vault_private.%I from public, anon, authenticated', t);", "execute format('grant select on vault_private.%I to authenticated', t);"),
    ("a clear is told of again each time", ACC, "SET generation = ?1, cursor = 0, clears = ?2", "SET generation = ?1, cursor = 0, clears = 0 * ?2"),
    ("what was never sent is dropped at a clear", ACC, "if !unsent.is_empty() {\n            let contents", "if false {\n            let contents"),
    ("the old history stays after a clear elsewhere", ACC, "let next = Self::product_at(&self.folder, folder + 1)?;", "let next = Self::product_at(&self.folder, folder)?;"),
    ("unsealed text is read in", ACC, "// Something open where", "(false, true, _) => body.strip_prefix(\"1:\").map(|c| c.as_bytes().to_vec()),\n            // Something open where"),
    ("damage is not told", ACC, "        self.damaged == 0\n", "        true\n"),
    ("a server that lost changes is not filled in", ACC, "if head < cursor {", "if false {"),
    ("two people share one folder", ACC, "json!([scope.app, scope.person])", "json!([scope.app])"),
    ("a key of another person is used", ACC, "if key.is_some_and(|k| *k.scope() != self.scope) {", "if false {"),
    ("unsent work goes with the copy", ACC, "if waiting > 0 && !lose_unsent {", "if false && !lose_unsent {"),
    ("sync before the key opens an empty journal", ACC, "        if self.sealed && key.is_none() {\n            return Err(SyncError::Locked);", "        if self.sealed && key.is_none() {\n            return Ok(Synced::default());"),
    ("the recovery key is not checked against the account", SEAL, "if stands[\"key_id\"] != self.key.id() {", "if false {"),
    ("a changed key is taken", SEAL, "if held.is_some() { Err(KeyError::KeyChanged)", "if false { Err(KeyError::KeyChanged)"),
    ("changes carry their text", SEAL, "Ok(format!(\"1:{}\", hex(&seal(&key, &padded, &bound)?)))", "Ok(format!(\"1:{}\", hex(&[seal(&key, &padded, &bound)?, content.to_vec()].concat())))"),
    ("a removal does not travel", CARRY, "let removed_at_ms = held_removal.max(sent.removed_at_ms);", "let removed_at_ms = held_removal;"),
    ("an older grade wins", CARRY, "(b.0, b.1.as_str()) > (a.0, a.1.as_str())", "(b.0, b.1.as_str()) < (a.0, a.1.as_str())"),
    ("a clear is not counted", "native/crates/kairo-core/src/store.rs", "        crate::carry::count_a_clear(&tx)?;\n", ""),
]

def run_whole(command, **how):
    """Like subprocess.run, but one that never ends goes with everything it started."""
    p = subprocess.Popen(command, **how)
    try:
        out, _ = p.communicate(timeout=240)
        return subprocess.CompletedProcess(command, p.returncode, out)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGTERM)
        p.communicate(timeout=30)
        raise

def main():
    only = sys.argv[1:]
    missed = []
    with tempfile.TemporaryDirectory() as home:
        copy = pathlib.Path(home) / "kairo"
        skip = shutil.ignore_patterns("target", ".git", "build", "ios", "node_modules")
        for part in ("cloud", "native"):
            shutil.copytree(ROOT / part, copy / part, ignore=skip)
        if (ROOT / "cloud/gateway/node_modules").exists():
            shutil.copytree(ROOT / "cloud/gateway/node_modules", copy / "cloud/gateway/node_modules")
        def run():
            p = run_whole(["bash", str(copy / "cloud/lab.sh"), "-p", "kairo-cloud", "--test", "journeys"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
            return p.returncode, p.stdout
        status, out = run()
        if status or "17 passed" not in out:
            sys.exit("the journeys do not pass as they are:\n" + out[-3000:])
        for name, file, old, new in FAULTS:
            if only and not any(o in name for o in only):
                continue
            path = copy / file
            text = path.read_text()
            if text.count(old) != 1:
                missed.append(name); print(f"NOT PLANTED  {name}: its text is there {text.count(old)} times", flush=True); continue
            path.write_text(text.replace(old, new))
            try:
                status, out = run()
            except subprocess.TimeoutExpired:
                status, out = 1, "test never ends ... FAILED"
            path.write_text(text)
            failed = re.findall(r"^test (\S+) \.\.\. FAILED", out, re.M) or re.findall(r"^test (never ends)", out, re.M)
            if status and failed:
                print(f"caught  {name}: {failed[0]}{f' and {len(failed) - 1} more' if len(failed) > 1 else ''}", flush=True)
            else:
                missed.append(name); print(f"{'DID NOT RUN' if status else 'MISSED'}  {name}\n{out[-700:] if status else ''}", flush=True)
    planted = len(FAULTS) if not only else "chosen"
    print(f"{planted} faults, {len(missed)} missed")
    sys.exit(bool(missed))

main()
