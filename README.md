# autodeploy

Push to your branch, and the site on your own server updates itself. It's for sites that need a server of their own, with a database on it. A site without one is better off on Netlify or Cloudflare, which already do this.

Once a minute the server asks GitHub for a new commit. If there is one, it:

1. runs the site's tests in a separate copy,
2. backs up the database,
3. installs the new version and checks that the site answers.

If the tests or the backup fail, the site isn't touched. It tries twice more, in case the network was to blame, then skips that commit. If the new version doesn't start or answer, the previous one is put back right away. A skipped commit stays skipped until you push a newer one.

The server only reaches out to GitHub, so there is no webhook to open up and no password to store.

## Set up a server

It needs Linux with systemd, git, curl, python3, and `sudo` that works without a password. Once per server, however many sites it runs:

```bash
git clone https://github.com/christyono/autodeploy.git ~/autodeploy
```

Then once per site, for a site that is already installed and running from a git clone:

```bash
~/autodeploy/autodeploy add ~/my-site
```

It installs the newest version once right away, to check that every step works on this server. After that it waits for pushes to the branch that folder is on. The folder has to be able to `git fetch` by itself, so a private repository needs a [deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys#deploy-keys). Read-only is enough.

## Add the settings to a site

Put a file called `autodeploy.conf` at the top of the site's repository:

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
| `backup` | Optional, but use it if there is a database. It runs with the version that is live. |
| `database` | Optional. An SQLite file. If a version that failed changed its tables, `autodeploy status` warns you. |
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

`bun test` runs every way an update can go wrong, with real git repositories and a pretend site. `test/systemd.sh` runs the real services, in CI.
