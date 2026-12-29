import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Real git repositories and real runs of the script. Only the site is pretend: "installing" copies app.txt to a file
// outside the repository, and a small server answers from that file, so the site is up unless it says "broken".
setDefaultTimeout(30_000);
const tool = join(import.meta.dir, "../autodeploy");
const cleanup: (() => void)[] = [];
afterAll(() => cleanup.forEach((f) => f()));

const CONF = (port: number) => `name=site
folder=app
port=${port}
test='! grep -q untested app.txt'
backup='cp ../../running "../../backup-$(cat ../../running)"'
install='bash install.sh'
health="http://127.0.0.1:$port/healthz"
database=../../site.db
`;
const INSTALL = `echo "installed $(cat app.txt)"
if grep -q wont-build app.txt; then exit 1; fi
cp app.txt ../../running
if grep -q new-table app.txt; then python3 -c 'import sqlite3; d = sqlite3.connect("../../site.db"); d.execute("create table extra (x)"); d.commit()'; fi
if grep -q cut-off app.txt; then kill -9 $(cat ../../pid); sleep 5; fi
`;

async function site() {
  const box = realpathSync(mkdtempSync(join(tmpdir(), "autodeploy-"))), at = (f: string) => join(box, f);
  const read = (f: string) => readFileSync(at(f), "utf8").trim();
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("", { status: read("running").includes("broken") ? 500 : 200 }) });
  cleanup.push(() => { server.stop(true); rmSync(box, { recursive: true, force: true }); });
  const env = { PATH: `${at("bin")}:${process.env.PATH}`, HOME: box, GIT_CONFIG_NOSYSTEM: "1", AUTODEPLOY_STATE: at("state"), AUTODEPLOY_BACKUPS: at("copies"), AUTODEPLOY_NO_SERVICE: "1", AUTODEPLOY_WAIT: "1", AUTODEPLOY_SETTLE: "0", AUTODEPLOY_PAUSE: "0" };
  const sh = async (cmd: string, cwd = box) => {
    const p = Bun.spawn(["bash", "-c", cmd], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out: out + err };
  };
  const must = async (cmd: string, cwd?: string) => { const r = await sh(cmd, cwd); if (r.code) throw new Error(`${cmd}\n${r.out}`); return r.out.trim(); };
  const push = async (app: string, more = "true") => {
    writeFileSync(at("dev/app/app.txt"), app);
    await must(`${more}; git add -A && git -c user.name=t -c user.email=t@example.com commit -qm "${app}" && git push -q origin main`, at("dev"));
    return must("git rev-parse HEAD", at("dev"));
  };
  await must("git init -q --bare -b main origin.git && git clone -q origin.git dev 2>/dev/null && git -C dev checkout -q -B main && mkdir dev/app");
  writeFileSync(at("dev/autodeploy.conf"), CONF(server.port!)); writeFileSync(at("dev/app/install.sh"), INSTALL);
  await must(`python3 -c 'import sqlite3; d = sqlite3.connect("site.db"); d.execute("create table people (x)"); d.commit()'`);
  const one = await push("one");
  await must("git clone -q origin.git live && cp live/app/app.txt running");
  const go = (args: string) => sh(`"${tool}" ${args}`), head = () => must("git rev-parse HEAD", at("live"));
  return { at, read, sh, must, push, go, head, one, run: () => go("run site"), add: () => go("add live"),
    /** Added, and past the first install. */
    added: async () => { const r = await go("add live"); if (r.code) return r; const first = await go("run site"); rmSync(at("backup-one"), { force: true }); return first; } };
}

test.concurrent("a push is tested, backed up, installed and live, and then left alone", async () => {
  const s = await site();
  // The process that runs may be older than the folder, so the first look installs it even though nothing is new.
  writeFileSync(s.at("running"), "older"); expect(await s.add()).toMatchObject({ code: 0 });
  expect((await s.go("status")).out).toContain("not known until");
  expect((await s.run()).out).toContain("Live:"); expect(s.read("running")).toBe("one"); expect(s.read("backup-older")).toBe("older");
  expect(await s.run()).toEqual({ code: 0, out: "" });
  const two = await s.push("two"), r = await s.run();
  expect(r.code).toBe(0); expect(r.out).toContain("Live:");
  expect(s.read("running")).toBe("two"); expect(await s.head()).toBe(two); expect(s.read("backup-one")).toBe("one");
  expect(await s.run()).toEqual({ code: 0, out: "" });
  const status = await s.go("status"); expect(status.code).toBe(0); expect(status.out).toContain("two"); expect(status.out).not.toContain("PROBLEM");
  expect(await s.must("git worktree list | wc -l", s.at("live"))).toBe("1");
});

test.concurrent("failing tests never touch the site, are tried three times, and a newer commit gets through", async () => {
  const s = await site(); await s.added(); await s.push("untested");
  for (const last of [false, false, true]) { const r = await s.run(); expect(r.code).toBe(1); expect(r.out).toContain(last ? "Skipped until" : "Trying again"); }
  expect(await s.run()).toEqual({ code: 0, out: "" });
  expect(await s.head()).toBe(s.one); expect(s.read("running")).toBe("one"); expect(existsSync(s.at("backup-one"))).toBe(false);
  const status = await s.go("status"); expect(status.code).toBe(1); expect(status.out).toContain("its tests failed");
  await s.push("three"); expect((await s.run()).code).toBe(0); expect(s.read("running")).toBe("three"); expect((await s.go("status")).code).toBe(0);
});

for (const app of ["broken", "wont-build"]) test.concurrent(`a version that is ${app} is undone, and not tried again until asked`, async () => {
  const s = await site(); await s.added(); await s.push(app);
  const r = await s.run(); expect(r.code).toBe(1); expect(r.out).toContain("The previous version is back"); expect(r.out).toContain("Skipped until"); expect(r.out).not.toContain("tables");
  expect(s.read("running")).toBe("one"); expect(await s.head()).toBe(s.one);
  expect(await s.run()).toEqual({ code: 0, out: "" });
  await s.go("retry site"); expect((await s.run()).code).toBe(1);
  expect((await s.go("log site")).out).toContain(`installed ${app}`);
});

test.concurrent("says so when a failed version changed the database, or when going back fails too", async () => {
  const s = await site(); await s.added(); await s.push("broken new-table");
  expect((await s.run()).out).toContain("changed the database's tables");
  const d = await site(); await d.added(); await d.push("broken", `printf 'touch ../../stuck\\ncp app.txt ../../running\\n' > app/install.sh`);
  await d.must(`sed -i.bak '1i\\
if [ -e ../../stuck ]; then exit 1; fi
' live/app/install.sh && cd live && git -c user.name=t -c user.email=t@example.com commit -qam guard && git push -q -f origin main && git rev-parse HEAD > ../state/site/live`);
  await d.must("git fetch -q && git reset -q --hard origin/main", d.at("dev")); await d.push("broken", `printf 'touch ../../stuck\\ncp app.txt ../../running\\n' > app/install.sh`);
  expect((await d.run()).out).toContain("THE SITE MAY BE DOWN"); expect((await d.go("status")).out).toContain("THE SITE MAY BE DOWN");
});

test.concurrent("an update that was cut off is undone, and given up on after three times", async () => {
  const s = await site(); await s.added(); const bad = await s.push("cut-off");
  const cut = () => s.sh(`echo $$ > pid; exec "${tool}" run site`);
  await cut(); expect(existsSync(s.at("state/site/switching"))).toBe(true); expect(await s.head()).toBe(bad);
  const r = await s.run(); expect(r.out).toContain("was cut off"); expect(r.out).toContain("Trying again");
  expect(s.read("running")).toBe("one"); expect(await s.head()).toBe(s.one);
  await cut(); expect((await s.run()).out).toContain("Trying again"); await cut(); expect((await s.run()).out).toContain("Skipped until");
  expect(await s.run()).toEqual({ code: 0, out: "" }); expect(s.read("running")).toBe("one");
});

test.concurrent("holds off when the folder was changed by hand, and says it once", async () => {
  const s = await site(); await s.added(); await s.push("two");
  writeFileSync(s.at("live/app/app.txt"), "mine");
  expect((await s.run()).out).toContain("were changed on this machine"); expect((await s.run()).out).toBe(""); expect(s.read("live/app/app.txt")).toBe("mine");
  await s.must("git -c user.name=t -c user.email=t@example.com commit -qam mine", s.at("live"));
  expect((await s.run()).out).toContain("aren't on GitHub"); expect(s.read("running")).toBe("one");
  await s.must("git reset -q --hard HEAD~1", s.at("live")); expect((await s.run()).code).toBe(0); expect(s.read("running")).toBe("two");
});

test.concurrent("a failed backup stops the update, and GitHub being away changes nothing", async () => {
  const s = await site(); await s.added(); await s.push("two");
  await s.must("mkdir backup-one && chmod 500 backup-one");
  expect((await s.run()).out).toContain("the backup failed"); expect(s.read("running")).toBe("one"); expect(await s.head()).toBe(s.one);
  await s.must("rmdir backup-one && mv origin.git away.git");
  expect((await s.run()).out).toContain("Can't get main"); expect((await s.run()).out).toBe(""); expect((await s.go("status")).out).toContain("can't reach GitHub");
  await s.must("mv away.git origin.git"); expect((await s.run()).code).toBe(0); expect(s.read("running")).toBe("two");
});

test.concurrent("a site that never had a settings file can be added, and broken settings are refused", async () => {
  const s = await site();
  await s.push("two", "git rm -q --cached autodeploy.conf; mv autodeploy.conf ../kept"); await s.must("git pull -q && cp app/app.txt ../running", s.at("live"));
  expect(await s.added()).toMatchObject({ code: 1, out: expect.stringContaining("no autodeploy.conf") });
  await s.push("three", "mv ../kept autodeploy.conf"); expect((await s.added()).code).toBe(0); expect((await s.run()).code).toBe(0); expect(s.read("running")).toBe("three");
  await s.push("four", "sed -i.bak '/^health/d' autodeploy.conf; rm *.bak"); expect((await s.run()).out).toContain("has no health"); expect(s.read("running")).toBe("three");
  await s.push("five", "echo 'if' >> autodeploy.conf"); expect((await s.run()).out).toContain("isn't valid bash");
});

test.concurrent("won't add a site that is down or ahead of GitHub, and remove leaves the site alone", async () => {
  const s = await site();
  writeFileSync(s.at("running"), "broken"); expect((await s.added()).out).toContain("doesn't answer"); writeFileSync(s.at("running"), "one");
  await s.must("git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m mine", s.at("live")); expect((await s.added()).out).toContain("aren't on GitHub");
  await s.must("git reset -q --hard HEAD~1", s.at("live")); await s.added();
  expect((await s.go("remove site")).code).toBe(0); expect(s.read("running")).toBe("one"); expect((await s.go("status")).out).toContain("No sites yet"); expect((await s.go("run site")).code).toBe(1);
});

test.concurrent("settings kept on the machine work too, with a backup of its own that keeps five copies", async () => {
  const s = await site(); await s.added();
  await s.must("grep -v '^backup=' dev/autodeploy.conf > state/site/settings");
  await s.push("two", "git rm -q --cached autodeploy.conf; rm autodeploy.conf"); expect((await s.run()).code).toBe(0); // backed up the old way, by the version that was live
  await s.must("mkdir -p copies/site/2020-01-0{1,2,3,4,5}-000000");
  await s.push("three"); expect((await s.run()).code).toBe(0); expect(s.read("running")).toBe("three");
  const copies = readdirSync(s.at("copies/site")).sort(); expect(copies.length).toBe(5); expect(copies[0]).toBe("2020-01-02-000000");
  expect(await s.must(`python3 -c 'import sqlite3, sys; print(sqlite3.connect(sys.argv[1]).execute("select name from sqlite_master").fetchall())' copies/site/${copies[4]}/site.db`)).toContain("people");
  // Without the database there is nothing to go back to, so nothing is updated.
  await s.must("mv site.db away.db"); await s.push("four"); expect((await s.run()).out).toContain("the backup failed"); expect(s.read("running")).toBe("three");
  await s.must("mv away.db site.db; rm state/site/settings"); expect((await s.run()).out).toContain("no autodeploy.conf");
});

test.concurrent("a machine GitHub doesn't know gets a key of its own, and says where to add it", async () => {
  const s = await site(); mkdirSync(s.at("bin"));
  const stub = (name: string, does: string) => { writeFileSync(s.at(`bin/${name}`), `#!/bin/bash\n${does}\n`); chmodSync(s.at(`bin/${name}`), 0o755); };
  // ssh lets in whoever "GitHub" was told about. Fetching over https fails right away, without a network.
  stub("ssh", `[ -e "${s.at("known")}" ] || exit 255; exec git upload-pack "${s.at("origin.git")}"`); stub("gh", "exit 1");
  await s.must("git config http.proxy http://127.0.0.1:1 && git remote set-url origin https://github.com/someone/private.git", s.at("live"));
  const no = await s.add(); expect(no.code).toBe(1); expect(no.out).toContain("https://github.com/someone/private/settings/keys/new");
  const key = s.read(".ssh/autodeploy-someone-private.pub"); expect(key).toStartWith("ssh-ed25519 "); expect(no.out).toContain(key);
  expect(await s.must("git remote get-url origin", s.at("live"))).toBe("https://github.com/someone/private.git");
  writeFileSync(s.at("known"), ""); const yes = await s.add(); expect(yes).toMatchObject({ code: 0, out: expect.stringContaining("with its own key") }); expect(s.read(".ssh/autodeploy-someone-private.pub")).toBe(key);
  await s.push("two"); expect((await s.run()).code).toBe(0); expect(s.read("running")).toBe("two");

  // Signed in to gh, nobody has to do anything.
  const g = await site(); mkdirSync(g.at("bin"));
  for (const [name, does] of [["ssh", `[ -e "${g.at("known")}" ] || exit 255; exec git upload-pack "${g.at("origin.git")}"`], ["gh", `echo "$@" > "${g.at("known")}"`]] as const) { writeFileSync(g.at(`bin/${name}`), `#!/bin/bash\n${does}\n`); chmodSync(g.at(`bin/${name}`), 0o755); }
  await g.must("git config http.proxy http://127.0.0.1:1 && git remote set-url origin https://github.com/someone/private.git", g.at("live"));
  expect((await g.add()).code).toBe(0); expect(g.read("known")).toContain("--repo someone/private"); expect(g.read("known")).not.toContain("write");
});
