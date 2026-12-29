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
    ("a revoked session deletes the account", SQL, "if exists (select 1 from vault_private.devices d where d.session_id = sess and d.revoked_at is not null) then", "if false then"),
    ("a device's place is taken with another key", SQL, "where d.public_key = excluded.public_key", ""),
    ("a swapped device key is approved", SQL, "and d.public_key = vault_approve.public_key", ""),
    ("a revoked device is approved again", SQL, "vault_approve.public_key and d.revoked_at is null;", "vault_approve.public_key;"),
    ("unsealed changes are taken", SQL, "if rules.sealed_only and (one ->>", "if false and (one ->>"),
    ("the storage limit is not kept", SQL, "if acc.bytes > rules.max_bytes then", "if false then"),
    ("any number of changes at once", SQL, "or jsonb_array_length(changes) > 500 then", "then"),
    ("writes do not take turns", SQL, "a.owner = auth.uid() for update; else", "a.owner = auth.uid(); else"),
    ("signed-out visitors may call", SQL, "'grant execute on function %s to authenticated'", "'grant execute on function %s to authenticated, anon'"),
    ("a session with no device goes on", SQL, "if dev.device_id is null or (needs = 'reading'", "if (needs = 'reading'"),
    ("a password alone reads what is sealed", SQL, "or (needs = 'reading' and sealed_only and not dev.proven)", ""),
    ("a password alone clears and revokes", SQL, "or (needs = 'trusted' and not dev.proven and (sealed_only or exists (select 1 from vault_private.keys k where k.owner = who)))", ""),
    ("any proof will do", SQL, "and k.proof_hash = encode(sha256(convert_to(vault_prove.proof, 'UTF8')), 'hex')", ""),
    ("a device that changed hands stays trusted", SQL, "session_id = excluded.session_id, proven = false", "session_id = excluded.session_id"),
    ("a clear takes what the clearer had not seen", SQL, "if seen is distinct from acc.head then return", "if false then return"),
    ("a rewrite takes what the writer had not seen", SQL, "or seen is distinct from acc.head then", "then"),
    ("half a rewrite takes the log's place", SQL, "raise exception 'not_whole' using errcode = '22023';", "null;"),
    ("the old log stays beside a rewrite", SQL, "into step; delete from vault_private.changes c where c.owner = acc.owner; for one in", "into step; update vault_private.changes c set seq = -c.seq where c.owner = acc.owner; for one in"),
    ("a revoke does not ask for a new key", SQL, "update vault_private.accounts a set rotate = true where a.owner = acc.owner and exists", "update vault_private.accounts a set rotate = false where a.owner = acc.owner and exists"),
    ("a rewrite with the old key settles a revoke", SQL, "rotate = a.rotate and key is null,", "rotate = false,"),
    ("a password alone deletes at once", SQL, "and (d.proven or not has_key and d.added_at < now() - interval '7 days')", ""),
    ("asking again moves the day", SQL, "coalesce(a.delete_after, now() + interval '7 days')", "now() + interval '8 days'"),
    ("the day comes and nothing happens", SQL, "where a.delete_after <= now() for update", "where false for update"),
    ("anyone can keep an account from being deleted", SQL, "vault_private.caller(true, 'trusted'); begin update vault_private.accounts a set delete_after = null", "vault_private.caller(true, 'joined'); begin update vault_private.accounts a set delete_after = null"),
    ("an old sign-in may delete the account", SQL, "extract(epoch from now()) - 600", "extract(epoch from now()) - 600000"),
    ("a deletion leaves the rest of the ledger", SQL, "delete from vault_private.ledger l where l.owner = who;", ""),
    ("a restore brings back a revoked phone", SQL, "set revoked_at = one.at, sealed_key = null", "set sealed_key = null"),
    ("a restore brings back cleared days", SQL, "delete from vault_private.changes c where c.owner = upto.owner;", ""),
    ("a restore brings back a deleted account", SQL, "delete from auth.users u where u.id = one.owner;", "perform 1;"),
    # The exchange
    ("a step nobody can prove is followed", ACC, 'if text("proof") != proof {', "if false {"),
    ("the server's word for the generation is enough", ACC, "if from != now {", "if false {"),
    ("a clear is followed by a phone that is locked", ACC, 'None if !P::ALL_PRIVATE && step["kind"] == "rewrite" => {}', "None if !P::ALL_PRIVATE => {}"),
    ("a clear leaves what was put aside", ACC, "if !untold.is_empty() { self.forget_held_but", "if false { self.forget_held_but"),
    ("what a phone had is forgotten at a new key", ACC, "const FORGET: &str = \"DELETE FROM confirmed;", "const FORGET: &str = \"DELETE FROM had; DELETE FROM confirmed;"),
    ("a clear before the first meeting clears the account", ACC, "if place.generation == 0 {", "if false {"),
    ("a server put back from a backup stops the phone", ACC, "if now < place.generation {", "if false {"),
    ("private text is read in unsealed", ACC, "&& !P::is_private(c)", ""),
    ("damage and locks are not told", ACC, "self.damaged == 0 && self.locked == 0", "true"),
    ("what was locked is not read once unlocked", ACC, 'if ring.key().is_some() && self.count("locked")? > 0 {', "if false {"),
    ("another history under the same number is taken for this one", ACC, 'if said["at"] != link {', "if false {"),
    ("a gap in the numbers is passed over", ACC, "if seq != page.cursor + 1 {", "if false {"),
    ("a key of another person is used", ACC, "if ring.key().is_some_and(|k| *k.scope() != self.scope) {", "if false {"),
    ("another person's session is used", ACC, 'if said["person"] == self.scope.person.as_str() {', "if true {"),
    ("sync before the key opens an empty journal", ACC, "if P::ALL_PRIVATE && ring.key().is_none() { return Err(SyncError::Locked);", "if P::ALL_PRIVATE && ring.key().is_none() { return Ok(Synced::default());"),
    ("the new key waits until something was sent with the old", ACC, "if unlocked && (about.rotate || terms.is_some()) {", "if unlocked && self.unconfirmed()?.is_empty() && (about.rotate || terms.is_some()) {"),
    ("a new key is asked for and the old one kept", ACC, "let (key, new) = if why.new_key {", "let (key, new) = if false {"),
    ("a choice about notes is not told", ACC, "self.wanted.clone().filter(|w| *w != self.terms)", "None"),
    ("a choice about notes is not kept", ACC, 'self.db.execute("UPDATE place SET wanted = ?1", params![terms])?;', ""),
    ("a phone goes on under the old terms", ACC, "self.product.set_terms(&agreed);", ""),
    ("a history grows for ever", ACC, "place.cursor > now * 2 + SLACK", "false"),
    ("what a clear had not seen is dropped", ACC, "if !unseen.is_empty() {", "if false {"),
    ("what was cleared on purpose is offered back", ACC, "if !self.known_here(&content)? {", "if true {"),
    ("what was never sent is dropped at a clear", ACC, "if !unsent.is_empty() {", "if false {"),
    ("only one unsent day is put aside", ACC, "self.unconfirmed()?.into_iter().map(|i| i.content).collect();", "self.unconfirmed()?.into_iter().take(1).map(|i| i.content).collect();"),
    ("folders a kill left behind stay", ACC, "fs::remove_dir_all(entry.path())?;", "let _ = entry.path();"),
    ("half a file stays behind", ACC, "fs::remove_file(entry.path())?;", "let _ = entry.path();"),
    ("a newer app's change is called damage", ACC, ".is_some_and(|v| v > 1)", ".is_some_and(|v| v > 100)"),
    ("an empty page ends the reading", ACC, "|| (changes.is_empty() && cursor != head)", ""),
    ("the place moves on before the days are saved", ACC, "if !page.good.is_empty() && !self.product.apply(", 'self.db.execute("UPDATE place SET cursor = ?1, link = ?2", params![page.cursor, page.link])?; if !page.good.is_empty() && !self.product.apply('),
    ("a store that went back is not filled in", ACC, "if self.went_back()? {", "if false {"),
    ("two people share one folder", ACC, "json!([scope.app, scope.person])", "json!([scope.app])"),
    ("unsent work goes with the copy", ACC, "if waiting > 0 && !lose_unsent {", "if false && !lose_unsent {"),
    # Keys
    ("a phone already with a key takes a server without one for a new account", SEAL, "return if ring.key().is_some() {", "return if false {"),
    ("a device the server added is given the new key", SEAL, 'if text("member") != held.member(id, public) {', "if false {"),
    ("the paper key opens only the first key", SEAL, '"recovery": card.wrap(&new)?', '"recovery": card.wrap(old)?'),
    ("a phone let in before a new key is stuck", SEAL, "&& self.next(&at, sealed, id).is_ok()", "&& false && self.next(&at, sealed, id).is_ok()"),
    ("the code says nothing of the key", SEAL, 'letters(&self.mac("vault/offer/v1", &json!([device_id, public_key]))[..10])', 'letters(&Sha256::digest(format!("{device_id}{public_key}"))[..10])'),
    ("changes carry their text", SEAL, "hex(&seal(&key, &padded, &bound)?)", "hex(&[seal(&key, &padded, &bound)?, content.to_vec()].concat())"),
    ("the recovery key is not checked against the account", SEAL, 'if stands["key_id"] != self.key.id() {', "if false {"),
    ("a key from the server is used without its code", SEAL, "return Err(KeyError::WrongCode);", ""),
    ("the compared code is short", SEAL, 'letters(&Sha256::digest(format!("vault/code/v1 {public_key}"))[..10])', 'letters(&Sha256::digest(format!("vault/code/v1 {public_key}"))[..3])'),
    ("sizes are told to the byte", SEAL, "const STEP: usize = 256;", "const STEP: usize = 1;"),
    ("a seal is not bound to whose it is", SEAL, "json!([self.app, self.person, purpose, more])", "json!([purpose, more])"),
    # Kairo's days
    ("a removal does not travel", CARRY, "let removed_at_ms = held_removal.max(sent.removed_at_ms);", "let removed_at_ms = held_removal;"),
    ("an older grade wins", CARRY, "(b.0, b.1.as_str()) > (a.0, a.1.as_str())", "(b.0, b.1.as_str()) < (a.0, a.1.as_str())"),
    ("days asked for before a clear come in after it", CARRY, "if read_clears(&tx)? != clears {", "if false {"),
    ("the clock does not follow what is merged", CARRY, "days.iter().map(CarriedDay::newest_ms).max().unwrap_or(0)", "0"),
]

def run_whole(command, **how):
    """Like subprocess.run, but one that never ends goes with everything it started."""
    p = subprocess.Popen(command, **how)
    try:
        out, _ = p.communicate(timeout=400)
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
            p = run_whole(["bash", str(copy / "cloud/lab.sh"), "-p", "vault", "-p", "kairo-cloud", "--lib", "--test", "edges", "--test", "promises", "--test", "two_kinds", "--test", "review", "--test", "journeys"], **both)
            return p.returncode, p.stdout
        run(True)
        status, out = run(True)
        if status or len(re.findall(r"^test .* ok$", out, re.M)) < 60:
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
            if status and failed and "THE SERVER DID NOT START" not in out:
                print(f"caught  {name}: {failed[0]}{f' and {len(failed) - 1} more' if len(failed) > 1 else ''}", flush=True)
            else:
                missed.append(name); print(f"{'DID NOT RUN' if status else 'MISSED'}  {name}\n{out[-900:] if status else ''}", flush=True)
    print(f"{len(chosen)} faults, {len(missed)} missed")
    sys.exit(bool(missed))

main()
