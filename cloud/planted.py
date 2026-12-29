#!/usr/bin/env python3
"""Puts one fault at a time into a copy of cloud/ and says which the tests miss.

A fault never touches this folder. `python3 cloud/planted.py` runs them all, `1/2` the first half; a missed one fails it.
A fault that does not build, or whose text is no longer in the code, fails it too: it proved nothing.
"""
import os, pathlib, re, shutil, signal, subprocess, sys, tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SQL = "cloud/supabase/migrations/20261228000000_vault.sql"
ACC, SEAL = "cloud/vault/src/account.rs", "cloud/vault/src/seal.rs"
DAYS = "cloud/kairo/src/lib.rs"
CARRY = "native/crates/kairo-core/src/carry.rs"
FAULTS = [
    # The server
    ("any signed-in person reads every account's changes", SQL, "where x.owner = acc.owner and x.seq", "where x.seq"),
    ("a signed-out session still works", SQL, "or not exists (select 1 from auth.sessions s where s.id = sess and s.user_id = who)", ""),
    ("a session with no device goes on", SQL, "if dev.device_id is null or (unlocked", "if (unlocked"),
    ("a password alone is enough", SQL, "if dev.device_id is null or (unlocked and not dev.proven and (select sealed_only from vault_private.settings)) then", "if dev.device_id is null then"),
    ("any proof will do", SQL, "and k.proof_hash = encode(sha256(convert_to(vault_prove.proof, 'UTF8')), 'hex')", ""),
    ("a device that changed hands stays trusted", SQL, "session_id = excluded.session_id, proven = false", "session_id = excluded.session_id"),
    ("a revoked session deletes the account", SQL, "if exists (select 1 from vault_private.devices d where d.session_id = sess and d.revoked_at is not null) then", "if false then"),
    ("who is asked before the row is locked", SQL, "begin if writes then select * into acc from vault_private.accounts a where a.owner = auth.uid() for update;", "begin perform vault_private.person(); select * into dev from vault_private.devices d where d.owner = auth.uid() and d.revoked_at is null and d.session_id = (auth.jwt() ->> 'session_id')::uuid; if dev.device_id is null or (unlocked and not dev.proven and (select sealed_only from vault_private.settings)) then raise exception 'device_not_allowed' using errcode = '42501'; end if; if writes then select * into acc from vault_private.accounts a where a.owner = auth.uid() for update; return acc; end if; if writes then"),
    ("a device's place is taken with another key", SQL, "where d.public_key = excluded.public_key", ""),
    ("a later key set replaces the first", SQL, "vault_set_keys.proof_hash) on conflict do nothing;", "vault_set_keys.proof_hash) on conflict (owner) do update set key_id = excluded.key_id, recovery = excluded.recovery, proof_hash = excluded.proof_hash;"),
    ("a swapped device key is approved", SQL, "and d.public_key = vault_approve.public_key", ""),
    ("a revoked device is approved again", SQL, "vault_approve.public_key and d.revoked_at is null;", "vault_approve.public_key;"),
    ("unsealed changes are taken", SQL, "if rules.sealed_only and", "if false and"),
    ("the storage limit is not kept", SQL, "if acc.bytes > rules.max_bytes then", "if false then"),
    ("any number of changes at once", SQL, "or jsonb_array_length(changes) > 500", ""),
    ("the same clear clears twice", SQL, "if done is null and generation = acc.generation then", "if true then"),
    ("a clear takes what the clearer had not seen", SQL, "if seen is distinct from acc.head then", "if false then"),
    ("changes for a cleared history are taken", SQL, "if generation is distinct from acc.generation then return jsonb_build_object('person', acc.owner, 'generation', acc.generation, 'stale', true); end if;", ""),
    ("an old sign-in may delete the account", SQL, "extract(epoch from now()) - 600", "extract(epoch from now()) - 600000"),
    ("writes do not take turns", SQL, "a.owner = auth.uid() for update; else", "a.owner = auth.uid(); else"),
    ("signed-out visitors may call", SQL, "'grant execute on function %s to authenticated'", "'grant execute on function %s to authenticated, anon'"),
    ("tables are open to the API's roles", SQL, "execute format('revoke all on vault_private.%I from public, anon, authenticated', t);", "execute format('grant select on vault_private.%I to authenticated', t);"),
    # The exchange
    ("a clear is told of again each time", ACC, 'tx.execute("INSERT OR IGNORE INTO told VALUES (?1)", params![clear])?; tx.execute_batch(FORGET)?; tx.commit()?; Ok(())', "tx.execute_batch(FORGET)?; tx.commit()?; Ok(())"),
    ("a clear nobody can prove is followed", ACC, '|| clear["proof"] != key.clear_proof(from, name)', ""),
    ("the server's word for the generation is enough", ACC, "return if from == now {", "return if true {"),
    ("what a clear had not seen is dropped", ACC, "if !unseen.is_empty() {", "if false {"),
    ("what was cleared on purpose is offered back", ACC, "if !self.known_here(&content)? {", "if true {"),
    ("a clear leaves what was put aside", ACC, "if !untold.is_empty() {", "if false {"),
    ("what was never sent is dropped at a clear", ACC, "if !unsent.is_empty() {", "if false {"),
    ("only one unsent day is put aside", ACC, "self.unconfirmed()?.into_iter().map(|i| i.content).collect();", "self.unconfirmed()?.into_iter().take(1).map(|i| i.content).collect();"),
    ("what was put aside is written over", ACC, "if file.exists() { read_held(&file)? } else { Vec::new() }", "Vec::new()"),
    ("the old history stays after a clear elsewhere", ACC, "let next = Self::product_at(&self.folder, folder + 1, &self.settings)?;", "let next = Self::product_at(&self.folder, folder, &self.settings)?;"),
    ("a server from before a clear empties the phone", ACC, "if now < generation {", "if false {"),
    ("folders a kill left behind stay", ACC, "fs::remove_dir_all(entry.path())?;", "let _ = entry.path();"),
    ("half a file stays behind", ACC, "fs::remove_file(entry.path())?;", "let _ = entry.path();"),
    ("unsealed text is read in", ACC, "// Something open where everything", '(false, true, _) => body.strip_prefix("1:").map(|c| c.as_bytes().to_vec()),\n// Something open where everything'),
    ("a newer app's change is called damage", ACC, ".is_some_and(|v| v > 1)", ".is_some_and(|v| v > 100)"),
    ("damage is not told", ACC, "self.damaged == 0", "true"),
    ("another history under the same number is taken for this one", ACC, 'if said["at"] != link {', "if false {"),
    ("a gap in the numbers is passed over", ACC, "if seq != page.cursor + 1 {", "if false {"),
    ("an empty page ends the reading", ACC, "|| (changes.is_empty() && cursor != head)", ""),
    ("another's change between read and write is skipped", ACC, 'number(&said, "added")? == sent && head', "head"),
    ("the place moves on before the days are saved", ACC, "if !page.good.is_empty() && !self.product.apply(", 'self.db.execute("UPDATE place SET cursor = ?1, link = ?2", params![page.cursor, page.link])?; if !page.good.is_empty() && !self.product.apply('),
    ("a store that went back is not filled in", ACC, "if self.went_back()? {", "if false {"),
    ("two people share one folder", ACC, "json!([scope.app, scope.person])", "json!([scope.app])"),
    ("a key of another person is used", ACC, "if key.is_some_and(|k| *k.scope() != self.scope) {", "if false {"),
    ("another person's session is used", ACC, 'if said["person"] == self.scope.person.as_str() {', "if true {"),
    ("unsent work goes with the copy", ACC, "if waiting > 0 && !lose_unsent {", "if false && !lose_unsent {"),
    ("sync before the key opens an empty journal", ACC, "if self.sealed && key.is_none() { return Err(SyncError::Locked);", "if self.sealed && key.is_none() { return Ok(Synced::default());"),
    # Keys
    ("the recovery key is not checked against the account", SEAL, 'if stands["key_id"] != self.key.id() {', "if false {"),
    ("a key from the server is used without its code", SEAL, "return Err(KeyError::WrongCode);", ""),
    ("the code says nothing of the key", SEAL, 'letters(&self.mac("vault/offer/v1", &json!([device_id, public_key]))[..10])', 'letters(&Sha256::digest(format!("{device_id}{public_key}"))[..10])'),
    ("a changed key is taken", SEAL, "return if held.is_some() {", "return if false {"),
    ("another key set under a held key is taken", SEAL, "if held.id() != key_id {", "if false {"),
    ("the compared code is short", SEAL, 'letters(&Sha256::digest(format!("vault/code/v1 {public_key}"))[..10])', 'letters(&Sha256::digest(format!("vault/code/v1 {public_key}"))[..3])'),
    ("changes carry their text", SEAL, "hex(&seal(&key, &padded, &bound)?)", "hex(&[seal(&key, &padded, &bound)?, content.to_vec()].concat())"),
    ("sizes are told to the byte", SEAL, "const STEP: usize = 256;", "const STEP: usize = 1;"),
    ("a seal is not bound to whose it is", SEAL, "json!([self.app, self.person, purpose, more])", "json!([purpose, more])"),
    # Kairo's days
    ("notes stop after a clear elsewhere", DAYS, "notes: notes.0,", "notes: notes.0 && !folder.ends_with(\"history-2\"),"),
    ("a removal does not travel", CARRY, "let removed_at_ms = held_removal.max(sent.removed_at_ms);", "let removed_at_ms = held_removal;"),
    ("an older grade wins", CARRY, "(b.0, b.1.as_str()) > (a.0, a.1.as_str())", "(b.0, b.1.as_str()) < (a.0, a.1.as_str())"),
    ("days asked for before a clear come in after it", CARRY, "if read_clears(&tx)? != clears {", "if false {"),
    ("the clock does not follow what is merged", CARRY, "days.iter().map(CarriedDay::newest_ms).max().unwrap_or(0)", "0"),
    ("a clear has no name", "native/crates/kairo-core/src/store.rs", "crate::carry::name_a_clear(&tx)?;", ""),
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

def anywhere(text):
    """The words of a fault wherever the formatter broke the line."""
    return re.compile(r"\s*".join(re.escape(part) for part in re.findall(r"\w+|[^\w\s]", text)))

def plant(path, old, new):
    text = path.read_text()
    found = list(anywhere(old).finditer(text))
    if len(found) != 1:
        return text, len(found)
    path.write_text(text[:found[0].start()] + new + text[found[0].end():])
    return text, 1

def main():
    part, of = 0, 1
    only = []
    check = "--check" in sys.argv
    for word in [w for w in sys.argv[1:] if w != "--check"]:
        if re.fullmatch(r"\d+/\d+", word): part, of = map(int, word.split("/")); part -= 1
        else: only.append(word)
    chosen = [f for i, f in enumerate(FAULTS) if i % of == part and (not only or any(o in f[0] for o in only))]
    if not chosen:
        sys.exit("no such fault")
    missed = []
    with tempfile.TemporaryDirectory() as home:
        copy = pathlib.Path(home) / "kairo"
        skip = shutil.ignore_patterns("target", ".git", "build", "ios", "node_modules")
        for folder in ("cloud", "native"):
            shutil.copytree(ROOT / folder, copy / folder, ignore=skip)
        if (ROOT / "cloud/gateway/node_modules").exists():
            shutil.copytree(ROOT / "cloud/gateway/node_modules", copy / "cloud/gateway/node_modules")
        for name, file, old, new in chosen:
            path = copy / file
            text, found = plant(path, old, new)
            path.write_text(text)
            if found != 1:
                missed.append(name); print(f"NOT PLANTED  {name}: its text is there {found} times", flush=True)
        if missed or check:
            sys.exit(bool(missed))
        def run(core):
            both = dict(stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
            if core:
                p = run_whole(["cargo", "test", "-p", "kairo-core", "--lib", "carry"], cwd=copy / "native", **both)
                if p.returncode:
                    return p.returncode, p.stdout
            p = run_whole(["bash", str(copy / "cloud/lab.sh"), "-p", "vault", "-p", "kairo-cloud", "--lib", "--test", "edges", "--test", "review", "--test", "journeys"], **both)
            return p.returncode, p.stdout
        run(True)
        status, out = run(True)
        if status or len(re.findall(r"^test .* ok$", out, re.M)) < 45:
            sys.exit("the tests do not pass as they are:\n" + out[-3000:])
        for name, file, old, new in chosen:
            path = copy / file
            text, _ = plant(path, old, new)
            try:
                status, out = run(file.startswith("native"))
            except subprocess.TimeoutExpired:
                status, out = 1, "test never ends ... FAILED"
            path.write_text(text)
            failed = re.findall(r"^test (.+?) \.\.\. FAILED", out, re.M)
            if status and failed:
                print(f"caught  {name}: {failed[0]}{f' and {len(failed) - 1} more' if len(failed) > 1 else ''}", flush=True)
            else:
                missed.append(name); print(f"{'DID NOT RUN' if status else 'MISSED'}  {name}\n{out[-900:] if status else ''}", flush=True)
    print(f"{len(chosen)} faults, {len(missed)} missed")
    sys.exit(bool(missed))

main()
