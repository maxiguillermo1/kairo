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
    ("a device's place is taken with another key", SQL, "where d.public_key = excluded.public_key and d.word_hash = excluded.word_hash", "where true"),
    ("a swapped device key is approved", SQL, "and d.public_key = vault_approve.public_key", ""),
    ("a revoked device is approved again", SQL, "d.public_key = vault_approve.public_key and d.revoked_at is null", "d.public_key = vault_approve.public_key"),
    ("unsealed changes are taken", SQL, "if rules.sealed_only and (one ->>", "if false and (one ->>"),
    ("the storage limit is not kept", SQL, "if acc.bytes > rules.max_bytes then", "if false then"),
    ("any number of changes at once", SQL, "or jsonb_array_length(changes) > 500 then", "then"),
    ("writes do not take turns", SQL, "a.owner = auth.uid() for update; else", "a.owner = auth.uid(); else"),
    ("signed-out visitors may call", SQL, "'grant execute on function %s to authenticated'", "'grant execute on function %s to authenticated, anon'"),
    ("a session with no device goes on", SQL, "if dev.device_id is null or (needs = 'reading'", "if (needs = 'reading'"),
    ("a password alone reads what is sealed", SQL, "or (needs = 'reading' and sealed_only and not dev.proven)", ""),
    ("a password alone clears and revokes", SQL, "or (needs = 'trusted' and not dev.proven and (sealed_only or has_key or not vault_private.settled(dev)))", ""),
    ("any proof will do", SQL, "and k.proof_hash = encode(sha256(convert_to(vault_prove.proof, 'UTF8')), 'hex')", ""),
    ("a device's number and public key are enough to take its place", SQL, "and d.word_hash = excluded.word_hash", ""),
    ("a clear takes what the clearer had not seen", SQL, "if seen is distinct from acc.head then return", "if false then return"),
    ("a rewrite takes what the writer had not seen", SQL, "or seen is distinct from acc.head then", "then"),
    ("half a rewrite takes the log's place", SQL, "raise exception 'not_whole' using errcode = '22023';", "null;"),
    ("the old log stays beside a rewrite", SQL, "into step; delete from vault_private.changes c where c.owner = acc.owner; for one in", "into step; update vault_private.changes c set seq = -c.seq where c.owner = acc.owner; for one in"),
    ("a revoke does not ask for a new key", SQL, "update vault_private.accounts a set rotate = true where a.owner = acc.owner and exists", "update vault_private.accounts a set rotate = false where a.owner = acc.owner and exists"),
    ("a rewrite with the old key settles a revoke", SQL, "if acc.rotate and key is null then", "if false then"),
    ("a password alone deletes at once", SQL, "or dev.proven or (not has_key and vault_private.settled(dev)) then", "or true then"),
    ("asking again moves the day", SQL, "coalesce(a.delete_after, now() + interval '7 days')", "now() + interval '8 days'"),
    ("the day comes and nothing happens", SQL, "where a.delete_after <= now() for update", "where false for update"),
    ("anyone can keep an account from being deleted", SQL, "declare acc vault_private.accounts := vault_private.caller(true, 'trusted'); begin if acc.delete_after is not null then", "declare acc vault_private.accounts := vault_private.caller(true, 'joined'); begin if acc.delete_after is not null then"),
    ("an old sign-in may delete the account", SQL, "extract(epoch from now()) - 600", "extract(epoch from now()) - 600000"),
    ("a deletion leaves the rest of the ledger", SQL, "delete from vault_private.ledger l where l.owner = who;", ""),
    ("a restore brings back a revoked phone", SQL, "do update set revoked_at = excluded.revoked_at, sealed_key = null, proven = false", "do update set sealed_key = null, proven = false"),
    ("a restore brings back cleared days", SQL, "delete from vault_private.changes c where c.owner = who; delete from vault_private.drafts c where c.owner = who; update vault_private.accounts a set generation = (d", "delete from vault_private.drafts c where c.owner = who; update vault_private.accounts a set generation = (d"),
    ("a restore brings back a deleted account", SQL, "delete from auth.users u where u.id = who; get diagnostics here", "perform 1; get diagnostics here"),
    # The exchange
    ("a step nobody can prove is followed", ACC, 'if text("proof") != old.step_proof(generation - 1, text("kind"), text("step_id"), next) {', "if false {"),
    ("the server's word for the generation is enough", ACC, "let step = theirs.get(&generation).ok_or(SyncError::StepNotProven)?;", "let Some(step) = theirs.get(&generation) else { continue };"),
    ("a clear is followed by a phone that is locked", ACC, 'None if !P::ALL_PRIVATE && step["kind"] == "rewrite" => {}', "None if !P::ALL_PRIVATE => {}"),
    ("a clear leaves what was put aside", ACC, "if !untold.is_empty() { self.forget_held_but", "if false { self.forget_held_but"),
    ("what a phone had is forgotten at a new key", ACC, "const FORGET: &str = \"DELETE FROM confirmed;", "const FORGET: &str = \"DELETE FROM had; DELETE FROM confirmed;"),
    ("a clear before the first meeting clears the account", ACC, "if place.generation == 0 {", "if false {"),
    ("a server put back from a backup stops the phone", ACC, "if shared == there.generation {", "if false {"),
    ("private text is read in unsealed", ACC, "&& !P::is_private(c)", ""),
    ("damage and locks are not told", ACC, "self.damaged == 0 && self.locked == 0", "true"),
    ("what was locked is not read once unlocked", ACC, 'if ring.key().is_some() && self.count("locked")? > 0 {', "if false {"),
    ("another history under the same number is taken for this one", ACC, 'if said["at"] != link {', "if false {"),
    ("a gap in the numbers is passed over", ACC, "if seq != page.cursor + 1 {", "if false {"),
    ("a key of another person is used", ACC, "if ring.key().is_some_and(|k| *k.scope() != self.scope) {", "if false {"),
    ("another person's session is used", ACC, 'if said["person"] == self.scope.person.as_str() {', "if true {"),
    ("sync before the key opens an empty journal", ACC, "if P::ALL_PRIVATE && ring.key().is_none() { return Err(SyncError::Locked);", "if P::ALL_PRIVATE && ring.key().is_none() { return Ok(Synced::default());"),
    ("the new key waits until something was sent with the old", ACC, "if unlocked && (about.rotate || place.has_news()) {", "if unlocked && self.unconfirmed()?.is_empty() && (about.rotate || place.has_news()) {"),
    ("a new key is asked for and the old one kept", ACC, "let (key, new) = if new_key {", "let (key, new) = if false {"),
    ("a choice about notes is not told", ACC, "self.server_at_ms.is_some_and(|at| at < self.terms.at_ms)", "false"),
    ("a choice about notes is not kept", ACC, '"UPDATE place SET terms = ?1, terms_at_ms = ?2", params![terms, at_ms],', '"UPDATE place SET terms = terms WHERE ?1 = ?2", params![terms, at_ms],'),
    ("a phone goes on under the old terms", ACC, "self.product.set_terms(&theirs.text);", ""),
    ("a history grows for ever", ACC, "place.cursor > now * 2 + SLACK", "false"),
    ("what a clear had not seen is dropped", ACC, "if !unseen.is_empty() {", "if false {"),
    ("what was cleared on purpose is offered back", ACC, "if !self.known_here(&content)? { unseen.push", "if true { unseen.push"),
    ("what was never sent is dropped at a clear", ACC, "if !unsent.is_empty() {", "if false {"),
    ("only one unsent day is put aside", ACC, "left.push(item.content);", "if left.is_empty() { left.push(item.content); }"),
    ("folders a kill left behind stay", ACC, "fs::remove_dir_all(entry.path())?;", "let _ = entry.path();"),
    ("half a file stays behind", ACC, "fs::remove_file(entry.path())?;", "let _ = entry.path();"),
    ("a newer app's change is called damage", ACC, ".is_some_and(|v| v > FORMAT)", ".is_some_and(|v| v > 100)"),
    ("an empty page ends the reading", ACC, "|| (changes.is_empty() && cursor != head)", ""),
    ("the place moves on before the days are saved", ACC, "// The history first, then the place in it: killed in between, the same page is read", "self.confirm(&page.good, Some((page.cursor, &page.link)), Some(&page))?; //"),
    ("a store that went back is not filled in", ACC, "if self.went_back()? {", "if false {"),
    ("two people share one folder", ACC, "json!([scope.app, scope.person])", "json!([scope.app])"),
    ("unsent work goes with the copy", ACC, "if held + only_here > 0 && !lose_it {", "if false && !lose_it {"),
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
    # What the second reviewer found, or planted and saw missed
    ("a revoked phone comes back with the key it knew", SQL, "and (not acc.rotate or k.paper_hash = encode(sha256(convert_to(vault_prove.paper, 'UTF8')), 'hex'))", ""),
    ("one session is two devices", SQL, "delete from vault_private.devices d where d.owner = who and d.session_id = sess and d.device_id <> dev.device_id;", ""),
    ("an old key is passed on", SQL, "and not acc.rotate and exists (select 1 from vault_private.keys k where k.owner = acc.owner and k.key_id = vault_approve.key_id)", ""),
    ("whoever comes first makes the keys", SQL, "acc := vault_private.caller(true, 'trusted'); end if; insert into vault_private.keys", "end if; insert into vault_private.keys"),
    ("anyone is settled", SQL, "and (d.added_at, d.device_id) < (dev.added_at, dev.device_id)", "and false"),
    ("a late page of a rewrite is kept", SQL, "if generation is distinct from acc.generation then return jsonb_build_object('person', acc.owner, 'stale', true);", "if false then return jsonb_build_object('person', acc.owner, 'stale', true);"),
    ("a rewrite may name a revoked phone and trust it", SQL, "where d.owner = acc.owner and d.device_id = one.device::uuid and d.revoked_at is null; if found", "where d.owner = acc.owner and d.device_id = one.device::uuid; if found"),
    ("a replayed revoke asks for no new key", SQL, "where a.owner = who and here = 1 and exists", "where a.owner = who and here = 99 and exists"),
    ("a revoke of a phone the backup never knew is passed over", SQL, "values (who, (d ->> 'device_id')::uuid, gen_random_uuid(), repeat('0', 64), repeat('0', 64), one.at)", "select who, v.device_id, v.session_id, v.public_key, v.word_hash, one.at from vault_private.devices v where v.owner = who and v.device_id = (d ->> 'device_id')::uuid"),
    ("a kept account is deleted after a restore", SQL, "elsif one.what = 'kept' then update vault_private.accounts a set delete_after = null where a.owner = who;", ""),
    ("one bad account stops a replay", SQL, "exception when others then failed", "exception when division_by_zero then failed"),
    ("an account that could not be put right is served", SQL, "if acc.closed then", "if false then"),
    ("drafts have no limit", SQL, "if (select sum(octet_length(c.body)) from vault_private.drafts c where c.owner = acc.owner) > rules.max_bytes then", "if false then"),
    ("unsealed drafts are taken", SQL, "if rules.sealed_only and exists (select 1 from jsonb_array_elements(changes)", "if false and exists (select 1 from jsonb_array_elements(changes)"),
    ("drafts stay after a rewrite", SQL, "end loop; delete from vault_private.drafts c where c.owner = acc.owner; update vault_private.accounts a set generation = step.generation, head = many", "end loop; update vault_private.accounts a set generation = step.generation, head = many"),
    ("a step does not say which key it brings", SEAL, "json!([self.scope.app, self.scope.person, from, kind, name, key_id])", "json!([self.scope.app, self.scope.person, from, kind, name, key_id.len()])"),
    ("a member's word leaves out the public key", SEAL, '&self.mac("vault/member/v1", &json!([device_id, public_key]))', '&self.mac("vault/member/v1", &json!([device_id, public_key.len()]))'),
    ("a choice about notes fits any step", SEAL, 'self.scope.bound("terms/v1", &[&generation.to_string(), step])', 'self.scope.bound("terms/v1", &[&generation.to_string()[..0], &step[..0]])'),
    ("a keychain that refuses is not noticed", SEAL, "(self.save)(&key).map_err(|_| KeyError::NotSaved)?;", "let _ = (self.save)(&key);"),
    ("an older choice about notes undoes a later one", ACC, "} else if theirs.holds_over(&own) {", "} else if true {"),
    ("a clear carries the choice this phone knew", ACC, "self.take_in(ring, &place, &[], &page.about)?;", ""),
    ("notes kept at home go with the copy", ACC, "let whole = self.product.whole_items().map_err(SyncError::Disk)?; Ok(whole", "let whole = self.items()?; Ok(whole"),
    ("a day is put aside without its note", ACC, "for item in self.product.whole_items().map_err(SyncError::Disk)? {", "for item in self.items()? {"),
    ("a day already known is put aside for its note's sake", ACC, "for content in [Some(content.to_vec()), P::lesser(content)].into_iter().flatten() {", "for content in [Some(content.to_vec())].into_iter().flatten() {"),
    ("a key that is out is taken on the server's word", ACC, "ring.key().is_some_and(|newest| newest.id() == id)", "ring.find(id).is_some()"),
    ("a clear is undone by a restored server", ACC, "if clearing {", "if false {"),
    ("starting over believes what a restored server confirmed", ACC, "let aside: Vec<Vec<u8>> = whole.into_iter().map(|i| i.content).collect();", "drop(whole); let aside = self.only_here()?;"),
    ("a restored server is written over unread", ACC, "} else if !page.good.is_empty() && !self.product.apply(&page.good, &clears).map_err(SyncError::Disk)? { return Ok(()); } (cursor, link)", "} (cursor, link)"),
    ("days from before a clear come back with a restore", ACC, "if behind.cleared {", "if false {"),
    ("after a restore the key a lost phone knew goes on", ACC, "self.rewrite(cloud, ring, true, Some((&behind.spot, cursor)))", "self.rewrite(cloud, ring, false, Some((&behind.spot, cursor)))"),
    ("what a newer app wrote is not told", ACC, "&& self.newer == 0", ""),
    ("what a newer app wrote is never read again", ACC, "if read_by < FORMAT {", "if false {"),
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
            p = run_whole(["bash", str(copy / "cloud/lab.sh"), "-p", "vault", "-p", "kairo-cloud", "--lib", "--test", "edges", "--test", "promises", "--test", "two_kinds", "--test", "review", "--test", "journeys", "--test", "review2", "--test", "review3"], **both)
            return p.returncode, p.stdout
        run(True)
        status, out = run(True)
        if status or len(re.findall(r"^test .* ok$", out, re.M)) < 90:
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
