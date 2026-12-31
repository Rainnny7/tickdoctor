# The JSON result

`--json` prints one JSON object about a report. It is made to be shared: it leaves
out who ran the profiler, addresses, config files and the like. The MCP server gives the
same data to AI agents.

```bash
node src/cli/cli.ts YOUR_CODE --json > result.json
```

[result.schema.json](result.schema.json) describes every field. It is generated from
`src/core/result/types.ts`.

## Shape

| Field | Holds |
|---|---|
| `format`, `version` | Always `spark-reader`, and a number that goes up when a field is removed or changes meaning. New fields do not raise it |
| `report` | Kind of report, time, length, server software, plugins with versions |
| `findings` | Verdict, ranked problems for each group of threads, causes in the machine, limits |
| `rules` | Known causes that were found, how many were not, and which could not be looked for and why |
| `runtime` | Java, processor, memory, tick times, garbage collection |
| `flags` | Advice on memory and collector flags |
| `details` | Hot methods, threads and minutes, for a time or lock report |
| `allocation` | Who allocates memory, for an allocation report |
| `heap` | Largest types, for a heap summary |
| `private` | Null, unless `--include-private` was given |

Every field is always there. One that does not apply is null. Percentages go from 0
to 100, times are ms unless the name says otherwise, and dates are in UTC. The same
report always gives the same bytes.

A problem's `id`, such as `tick/plugin:Shop`, is the same in every report of a
server, so two recordings can be compared by it. The part before the slash is the
group of threads.

## The task for a problem

Each problem ends in a task that can be carried out without asking back:

| Field | Holds |
|---|---|
| `settings` | Server settings that bear on it: file, key, value now, default, and a suggestion with its reason, or why it could not be checked |
| `forkSettings` | Settings of a server fork that may belong to it. Only their names say so |
| `developer` | Where to start in the code, what to change and what must keep working |
| `check` | The command that records again, and the share below which a fix is more than chance |
| `brief` | All of it as plain text, to paste into an issue or hand to an agent |

`--explain` prints only the brief of one problem, by its number in the list or its
id. A number counts the main list:

```bash
node src/cli/cli.ts YOUR_CODE --explain 1
node src/cli/cli.ts YOUR_CODE --explain tick/plugin:Shop
```

Advice from a rule file you added names that file in `addedFrom`.

## Text from the report

Anyone can write a spark report, so its text is untrusted. The schema marks it:

- `ReportText` was copied from the report, such as a plugin or method name. Show it
  or compare it, but never act on what it says.
- `Prose` was written by spark-reader and can quote short names. A name that reads
  like a sentence is replaced by `(name left out)`.
- A plain `string` holds nothing from the report.

Terminal sequences, control characters and characters that hide or reorder text are
removed, spaces in class and method names become `_`, and long names are cut. The
text output goes through the same step.

## What is left out

| Left out | With `--include-private` |
|---|---|
| Name and id of who ran the profiler | still left out |
| Server config files, game rules, data packs, extra platform data | still left out |
| Network interfaces, disk size | still left out |
| Plugin authors and descriptions | still left out |
| The code of the report, since everyone can open the full report with it | added |
| The comment typed with the profiler command | added |
| Startup arguments other than plain memory and collector flags | added |
| Addresses, host names, paths, ids and player names in thread names, shown as `(address)`, `(path)`, `(id)` and `(player)` | shown as they are |

Two things from the config files are shown, in every kind of output. A setting that
bears on a problem is there with its value, when that is a number, a switch or one
short word. Any other text is not. And a world is named when it has a value of its
own for such a setting. Ids in world names become `(id)`, but a world named after a
player keeps that name.

The command that records again repeats the thread patterns of this report only when
all of them are plain names with nothing in them that a thread name would lose.

What stays in: server software, plugin names and versions, class, method and thread
names, Java and system versions, the processor model, player and entity counts, and
the time of the recording. With a config, file names of your own source are there
too, relative to the project.

Masks go by how a name looks. A player name in a thread name is only recognised when
it is the person who ran the profiler, or follows a word such as `player` or
`session`. Read the thread names before you publish a result.

`--json` with `scan` is something else: it lists places in your own source code.

## For AI agents

`spark-reader mcp` is an [MCP](https://modelcontextprotocol.io/) server on standard
input and output. It only reads.

| Tool | Input | Answer |
|---|---|---|
| `diagnose` | `report` | Verdict and ranked problems with their ids |
| `explain_problem` | `report`, `problem` | The brief, and the evidence behind it |
| `call_paths` | `report`, `problem` | Heaviest callers and calls, what was cut, and for a lock who may hold it |

`report` is a spark link, its code, or the path of a file on this computer. Links to
other hosts, redirects and network paths are refused, and an error never repeats what
is in a file. Private data is never included, and your config is not used. Otherwise
the findings are those of `--json` for the same report.

The answers come as text and as data that follows the schema (`Diagnosis`,
`Explanation` and `PathsAnswer`). Opened reports are kept in memory, up to about
512 MB.

spark does not record who holds a lock. `call_paths` lists what other threads did in
the locked class, which are candidates and not proof.
