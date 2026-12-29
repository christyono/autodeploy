# autodeploy

Push to your branch, and the site on your own server updates itself. It's for sites that need a server of their own, with a database on it. A site without one is better off on Netlify or Cloudflare, which already do this.

Once a minute the server asks GitHub for a new commit. If there is one, it:

1. runs the site's tests in a separate copy,
2. backs up the database,
3. installs the new version and checks that the site answers.

If the tests or the backup fail, the site isn't touched. It tries twice more, in case the network was to blame, then skips that commit. If the new version doesn't start or answer, the previous one is put back right away. A skipped commit stays skipped until you push a newer one.

The server only reaches out to GitHub, so there is no webhook to open up and no password to store.

## Set it up

Tell Claude, on the machine the site runs on:

> Set up https://github.com/christyono/autodeploy for this site.

Or run it yourself, in the site's folder:

```bash
[ -d ~/autodeploy ] || git clone https://github.com/christyono/autodeploy.git ~/autodeploy; ~/autodeploy/autodeploy add
```

There is nothing to write first. It looks at the service that runs the site and finds out what to install, build, test, back up and restart, and which address to check. It shows you what it found and installs the newest version once, to prove that every step works. From then on it waits for pushes to the branch the folder is on.

If GitHub doesn't let the machine read a private repository, it makes a key for just that repository. It adds the key itself if `gh` is signed in there, and otherwise prints the key and the page to add it on.

The machine needs Linux with systemd, git, curl, python3, and `sudo` that works without a password.

### For Claude

You do the whole setup. Don't hand the steps to the person.

1. The site has to run from a git clone, on its branch, with everything pushed. If it runs from copied files, make a clone and move the settings and the database over. Stop the site while you move the database, and keep the old folder until the new one works.
2. It has to be a systemd service that starts with the machine and answers on a port. If it isn't, make one. Give it an address like `/healthz` that answers only when the site works, including its database.
3. If it has no tests, write a few for what must not break. Without tests, a version that starts but does the wrong thing still goes live.
4. Run the command above. If it stops, it says what is missing: fix that and run it again.
5. Read what it found. If something is wrong or missing, such as a database that isn't SQLite or an extra step after installing, write an `autodeploy.conf` as described below, push it, and run the command again.
6. You're done when it prints "Done". Tell the person that pushing to that branch is now a release.

Ask the person only for what you can't do yourself, such as adding the key on GitHub.

## Change the settings

What it found is in `~/.local/state/autodeploy/<site>/settings` on the machine, and you can change it there. To start over, run `autodeploy remove <site>` and add the site again.

A site can also bring its own settings, in a file called `autodeploy.conf` at the top of its repository. That one goes first:

```bash
name=my-site
test='bun install --frozen-lockfile && bun test'
backup='bun run backup'
install='bash deploy/install.sh'
health=http://127.0.0.1:3000/healthz
```

| Setting | |
| --- | --- |
| `name` | What this site is called in the commands below. |
| `install` | Installs and restarts the site. It runs for every update, and again to put the previous version back, so it must be safe to repeat. |
| `health` | An address on the server that answers only when the site works. |
| `test` | Optional. Runs in a fresh copy without your data or settings. |
| `backup` | Optional. Runs with the version that is live. Without it, the files in `database` are copied to `~/autodeploy-backups`, and the newest five copies are kept. |
| `database` | Optional. An SQLite file, or several with one on each line. If a version that failed changed the tables, `autodeploy status` warns you. |
| `folder` | Optional. The folder the commands run in, if that isn't the top one. |

The file is bash and is read at the top of the live folder, so a setting can look something up: `port="$(sed -n 's/^PORT=//p' .env)"`.

## Every day

```bash
autodeploy status
```

shows what is live, and what was skipped and why. Nothing notifies you, so look here when a push doesn't show up.

| | |
| --- | --- |
| `autodeploy log <site>` | Everything the last update printed |
| `autodeploy retry <site>` | Try a skipped commit again |
| `autodeploy remove <site>` | Stop updating a site. The site keeps running |
| `autodeploy update` | Get the newest autodeploy. It never updates itself, so one mistake here can't reach every site at once |

To go back to an older version, `git revert` and push.

## Good to know

- **The database isn't rolled back.** Putting a backup back would lose what people did since. So make changes the previous version can live with: add columns and tables first, and remove old ones in a later push.
- **Don't edit files on the server.** Updates stop until those changes are pushed or undone, rather than overwriting them.
- **Whoever can push to the branch can run commands on the server.** That is what deploying is, so be careful who you give access.

## Working on it

`bun test` runs every way an update can go wrong, with real git repositories and a pretend site. `test/systemd.sh` and `test/setup.sh` run the real services, in CI.
