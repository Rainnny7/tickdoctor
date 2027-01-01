# TickDoctor

Reads a [spark](https://spark.lucko.me/) report from any Minecraft server or proxy
and tells you whether there is a problem and what to fix first: what is slow, how
much it costs, which plugin or part of the server it belongs to, and what to try.

**[Open it in your browser](https://rainnny7.github.io/tickdoctor/)**: paste a spark
link or drop a file. The report is worked out on your computer and sent nowhere.

No report yet? Lag right now: run `/spark profiler start --timeout 600` and open the
link it gives you. For spikes, proxies and memory see
[how to record a good report](docs/reports.md).

## Run it as a command

You need [Node.js](https://nodejs.org/) 22.1 or newer. This installs the command, and running
it again updates it:

```bash
npm install -g https://github.com/Rainnny7/tickdoctor/releases/latest/download/tickdoctor.tgz
```

Then give it a report:

```bash
tickdoctor spark.lucko.me/YOUR_CODE
```

A link, with or without `https://`, the code on its own, or a [downloaded file](docs/reports.md#how-to-get-the-file)
all work, and no config is needed. A result saved with `--json` opens too, and a Java heap dump
(`.hprof`), whose sizes are estimates.

To install nothing, download `tickdoctor.mjs` from the
[latest release](https://github.com/Rainnny7/tickdoctor/releases/latest). It is the whole
program in one file: `node tickdoctor.mjs YOUR_CODE`.

TickDoctor is not on npm under its name. A package called that there is not this one.

## What you get

The output starts with a verdict (healthy, lag spikes, overloaded, a problem outside the
tick, or unknown) and a short ranked list. The rows never count the same time twice,
and the part no row explains is shown too. By default it is short enough to read in one go: the
platform, the verdict, what to do next, the list and short notes. Single causes come first, then
costs that add up from many small ones.

`--details` prints each row in full, with changes that players would notice marked and how to undo
them, and the measurements behind it all under "Details". `--find Shop` shows what one plugin or
method costs, also when it is not in the list, and `--at 21:04` what one minute (in UTC) was spent on.

If the report is too small to judge, it says so and names the command to run.

For a cost that comes from entities it names the most crowded places, with world and
coordinates. The counts are from the moment the report was made, so they show where to
look and prove nothing.

**The output holds world names and coordinates of crowded places**, also with `--json`.
Remove them before you share it if your players must not see them.

### Health reports

A health report (`/spark health upload`) works too. It says whether the server keeps up,
and checks memory, processor, disk, ping, crowded places and, when the server is slow,
settings worth a look. It cannot say which plugin or code is slow, because it does not
record any. For that it names the profiler command to run next.

### Proxies

A proxy has no ticks, so it is judged by its network threads. A few of them carry all
players, and whatever holds one up holds up every player on it. In this order it looks for:

1. a plugin that waits on a network thread, for example for a database
2. a network thread with hardly any time left
3. a plugin that does heavy work there, or that keeps single logins and pings waiting
4. a machine without processor time left
5. long or very frequent stops to clean memory

If there is none of that, it says so and lists the largest costs as information: compression,
logins, pings, the command list and so on. The report does not contain `velocity.toml` or
`config.yml`, so advice on a setting says "if you still use the default".

This is less certain than for game servers. It was checked on Velocity under test load, not on
a busy proxy with real players, and for BungeeCord and Waterfall only against their source.
Lag that comes from a server behind the proxy never shows here: record that server too.

## Useful options

| Option | What it does |
|---|---|
| `--details` | Everything, not only the short output |
| `--find <name>` | What one plugin or method costs, by its name or a part of it |
| `--at <HH:MM>` | What one minute spent its time on |
| `--tick-threads` | Only the threads that run the game tick |
| `--thread <regex>` | Only threads whose name matches |
| `--limit <n>` | Rows per section of the details (default 12) |
| `--no-micro` | Details without the long per-method list |
| `--flags` | Suggest Java startup flags from the report's statistics |
| `--explain <problem>` | Print one problem as a full task, by its number in the list or its id: exact settings, steps, how to check the fix |
| `--check-updates` | Look for newer versions of your plugins and mods ([what is sent](#checking-for-newer-versions)) |
| `--stacks` | Details with full call stacks |
| `--json` | One JSON result without private data, but with world names and coordinates ([what is in it](docs/result.md)) |
| `--save <server>` | Also keep the result on this computer, under a name you choose ([see below](#how-a-server-developed)) |
| `--include-private` | For yourself: adds the comment, all startup arguments and unmasked thread names |
| `--rules <packs>` | Choose rule packs: `jvm`, `kotlin`, `groovy`, `paper`, `folia`, `velocity`, `bungeecord` (chosen automatically by default) |
| `--rules-file <path>` | Add your own rules from a YAML file ([how to write one](docs/rules.md)) |

`tickdoctor --help` lists the rest.

The longer explanation of each fix is in [REMEDIATION.md](https://github.com/Rainnny7/tickdoctor/blob/master/REMEDIATION.md).

## Did the fix work?

Compare a report from before the fix with one from after it, recorded with about as many
players:

```bash
tickdoctor compare BEFORE_CODE AFTER_CODE
```

It says for the server, for each problem and for the methods of each plugin whether it was fixed, got
better, got worse, is new, or cannot be told, and lists what else was set up differently.

A server nobody changed is never the same twice, so one report on each side only proves that a
problem or a method is nearly gone. Three or more on each side, from different times, prove smaller changes:

```bash
tickdoctor compare --before A --before B --before C --after D --after E --after F
```

So record a few reports before you change anything. How it decides is in
[docs/result.md](docs/result.md#comparing-reports).

## How a server developed

Save results under a name for each server, and see figures, costs and what changed when:

```bash
tickdoctor YOUR_CODE --save survival
tickdoctor history survival
```

It ends with a command that compares two of them. Nothing is saved without `--save`, and nothing
leaves your computer. Saved results hold world names and coordinates. More in
[docs/history.md](docs/history.md).

## Checking for newer versions

Nothing is looked up unless you add `--check-updates`. It then sends the names of the
plugins and mods in the report to [Modrinth](https://modrinth.com/) and
[Hangar](https://hangar.papermc.io/), and nothing else: no versions, no figures and
nothing about your server. That includes the names of private plugins, which come back as
"not found".

Newer does not mean faster. Read what changed in a version before you update.

## Optional: map results to your own source code

If you develop plugins, the tool can point at the file and line in your code.

Copy [config.json.example](config.json.example) to `.tickdoctor/config.json` in your
home folder and edit the paths.

`config.json` lists your projects and the package names that belong to them. The
comments in [config.json.example](config.json.example) explain each field. A relative
`path` or rule file starts at the folder of the config. Use `--config <path>` or
`$TICKDOCTOR_CONFIG` to keep it elsewhere.

You can also search source for known problem patterns without any report:

```bash
tickdoctor scan ./src
```

A match is a place to look, not proof it is slow. Put `tickdoctor:ignore` in a
comment on the line, or the line above, to silence one. Rule ids directly after it
silence only those rules. Any other words are your reason.

## Use it from an AI agent

`tickdoctor mcp` is an MCP server with eight tools that only read: `diagnose`,
`explain_problem`, `call_paths`, `describe_server` (software, memory, settings, plugins),
`look_up` (one plugin or method), `show_minute`, `compare_reports` and `server_history`. Add it
to your agent's MCP settings:

```json
{
  "mcpServers": {
    "tickdoctor": { "command": "tickdoctor", "args": ["mcp"] }
  }
}
```

On Windows some agents cannot start it directly: use `"command": "cmd"` with
`["/c", "tickdoctor", "mcp"]`.

Then ask it about a spark link or a downloaded report. More in
[docs/result.md](docs/result.md#for-ai-agents).

## Limits

- The share beside a row is what was measured there, not what a fix would save.
- Advice is a starting point. Where no rule knows the problem, it is general.
- A lock row shows who waits, not who holds the lock. spark does not record that.
- Reports from game clients are read, but the advice is written for servers.
- A health report never shows which code is slow, only that something is.
- Positions of hoppers, furnaces and other block entities are not in reports, so no place
  can be named for them.
- A proxy has no ticks, worlds or settings files in its report. Players and ping are from
  the end of the recording.
- Allocation profiles (`--alloc`) need a server on Linux or macOS. On Windows
  spark uses its Java sampler, which records no native frames, so garbage
  collector, compiler and lock rules cannot fire.
- A heap summary lists objects by their own size, not what they keep alive, so
  it cannot prove a leak.
- Mapping to your source reads Java and Kotlin as code, and says when a line is not certain or
  your source is not the version that ran. Groovy is matched line by line and can miss. Reports
  without line numbers point to the method.

## Credits and licence

TickDoctor began as a fork of [spark-reader](https://github.com/tricrotism/spark-reader) by
tricrotism. The reports and their format come from [spark](https://github.com/lucko/spark) by
lucko. It is not an official part of spark.

[GPL-3.0](LICENSE) or later. [NOTICE](NOTICE) lists what comes from others.

To work on it, start with [docs/development.md](docs/development.md).
