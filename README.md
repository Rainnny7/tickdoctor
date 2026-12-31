# spark-reader

Reads a [spark](https://spark.lucko.me/) report from a Minecraft server or proxy
and tells you whether there is a problem and what to fix first: what is slow, how
much it costs, which plugin or part of the server it belongs to, and what to try.

## Install

You need [Node.js](https://nodejs.org/) 23.6 or newer.

```bash
git clone https://github.com/Rainnny7/spark-reader.git
cd spark-reader
npm install
```

## Run

```bash
node src/cli/cli.ts https://spark.lucko.me/YOUR_CODE
```

A link, the code on its own, or a downloaded file all work. No config file is
needed. A code or link is downloaded from spark's server; the report is analysed
on your computer.

The output starts with a verdict (healthy, lag spikes, overloaded, a problem outside the
tick, or unknown) and a short ranked list. The rows never count the same time twice,
and the part no row explains is shown too. Changes that players would notice are marked, with how to
undo them. Below the list, "Details" holds the measurements behind it.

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

## Capturing a good report

Run these in game or in the console. Capture while the problem is happening.

| Problem | Commands |
|---|---|
| Lag right now | `/spark profiler start --timeout 600` then `/spark health upload` |
| Lag that already happened | `/spark profiler stop` while spark's background profiler is running |
| Lag spikes | `/spark tickmonitor --threshold-tick 100` to confirm them, then `/spark profiler start --only-ticks-over 100 --timeout 900` |
| Memory or garbage collection | `/spark profiler start --alloc --thread * --timeout 600` |
| Suspected memory leak | `/spark profiler start --alloc --alloc-live-only --thread * --timeout 600`, then `/spark heapsummary` (pauses the server) |
| Proxy (Velocity) | `/sparkv profiler start --timeout 600 --not-combined` |

- On a proxy, `--not-combined` shows each network thread. Without it one full thread can
  hide in the average of all.
- Pick a tick threshold just above your normal tick time.
- Add `--thread *` when you suspect plugin background work or networking.
- Ten minutes or more gives the per-minute timeline something to show.
- A health report alone shows whether there is a problem, and a profile shows why.

## Useful options

| Option | What it does |
|---|---|
| `--tick-threads` | Only the threads that run the game tick |
| `--thread <regex>` | Only threads whose name matches |
| `--limit <n>` | Rows per section (default 12) |
| `--no-micro` | Hide the long per-method list |
| `--flags` | Suggest Java startup flags from the report's statistics |
| `--explain <problem>` | Print one problem as a full task, by its number in the list or its id: exact settings, steps, how to check the fix |
| `--check-updates` | Look for newer versions of your plugins and mods ([what is sent](#checking-for-newer-versions)) |
| `--stacks` | Show full call stacks |
| `--json` | One JSON result without private data, but with world names and coordinates ([what is in it](docs/result.md)) |
| `--save <server>` | Also keep the result on this computer, under a name you choose ([see below](#how-a-server-developed)) |
| `--include-private` | For yourself: adds the comment, all startup arguments and unmasked thread names |
| `--rules <packs>` | Choose rule packs: `jvm`, `kotlin`, `groovy`, `paper`, `folia` (chosen automatically by default) |
| `--rules-file <path>` | Add your own rules from a YAML file ([how to write one](docs/development.md#rules)) |

`node src/cli/cli.ts --help` lists the rest.

The longer explanation of each fix is in [REMEDIATION.md](REMEDIATION.md).

## Did the fix work?

Compare a report from before the fix with one from after it, recorded with about as many
players:

```bash
node src/cli/cli.ts compare BEFORE_CODE AFTER_CODE
```

It says for the server, for each problem and for the methods of each plugin whether it was fixed, got
better, got worse, is new, or cannot be told, and lists what else was set up differently.

A server nobody changed is never the same twice, so one report on each side only proves that a
problem or a method is nearly gone. Three or more on each side, from different times, prove smaller changes:

```bash
node src/cli/cli.ts compare --before A --before B --before C --after D --after E --after F
```

So record a few reports before you change anything. How it decides is in
[docs/result.md](docs/result.md#comparing-reports).

## How a server developed

Save results under a name for each server, and see figures, costs and what changed when:

```bash
node src/cli/cli.ts YOUR_CODE --save survival
node src/cli/cli.ts history survival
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

```bash
cp config.json.example config.json   # then edit the paths
```

`config.json` lists your projects and the package names that belong to them. The
comments in [config.json.example](config.json.example) explain each field. Use
`--config <path>` or `$SPARK_READER_CONFIG` to keep it elsewhere.

You can also search source for known problem patterns without any report:

```bash
node src/cli/cli.ts scan ./src
```

A match is a place to look, not proof it is slow. Put `spark-reader:ignore` in a
comment on the line, or the line above, to silence one.

## Use it from an AI agent

`spark-reader mcp` is an MCP server with five tools that only read: `diagnose`,
`explain_problem`, `call_paths`, `compare_reports` and `server_history`. Add it to your
agent's MCP settings:

```json
{
  "mcpServers": {
    "spark-reader": { "command": "node", "args": ["/path/to/spark-reader/src/cli/cli.ts", "mcp"] }
  }
}
```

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
- Mapping to your source matches text patterns and can miss.

## Credits

Built on spark-reader by [tricrotism](https://github.com/tricrotism/spark-reader).
The reports come from [spark](https://github.com/lucko/spark) by lucko.

Development notes are in [docs/development.md](docs/development.md).
