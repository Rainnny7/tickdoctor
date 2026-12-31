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

The output starts with a verdict (healthy, lag spikes, overloaded or unknown) and
a short ranked list. The rows never count the same time twice, and the part no row
explains is shown too. Changes that players would notice are marked, with how to
undo them. Below the list, "Details" holds the measurements behind it.

If the report is too small to judge, it says so and names the command to run.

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

- Pick a tick threshold just above your normal tick time.
- Add `--thread *` when you suspect plugin background work or networking.
- Ten minutes or more gives the per-minute timeline something to show.
- spark-reader does not read health reports yet. Upload one anyway if you are
  asking someone else for help.

## Useful options

| Option | What it does |
|---|---|
| `--tick-threads` | Only the threads that run the game tick |
| `--thread <regex>` | Only threads whose name matches |
| `--limit <n>` | Rows per section (default 12) |
| `--no-micro` | Hide the long per-method list |
| `--flags` | Suggest Java startup flags from the report's statistics |
| `--explain <problem>` | Print one problem as a full task, by its number in the list or its id: exact settings, steps, how to check the fix |
| `--stacks` | Show full call stacks |
| `--json` | One JSON result that is safe to share ([what is in it](docs/result.md)) |
| `--include-private` | For yourself: adds the comment, all startup arguments and unmasked thread names |
| `--rules <packs>` | Choose rule packs: `jvm`, `kotlin`, `groovy`, `paper`, `folia` (chosen automatically by default) |
| `--rules-file <path>` | Add your own rules from a YAML file ([how to write one](docs/development.md#rules)) |

`node src/cli/cli.ts --help` lists the rest.

The longer explanation of each fix is in [REMEDIATION.md](REMEDIATION.md).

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

`spark-reader mcp` is an MCP server with three tools that only read: `diagnose`,
`explain_problem` and `call_paths`. Add it to your agent's MCP settings:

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
- Health reports are not supported.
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
