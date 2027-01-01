# Local history

Save the result of a report under a name you choose, and see later how that server
developed and what changed when.

## Save

```bash
tickdoctor YOUR_CODE --save survival
```

Nothing is saved unless you name the server, and TickDoctor never guesses which
server a report is from. A name is up to 40 letters, digits, `-` and `_`. Upper and
lower case are the same server.

The result is stored, never the report, and without the parts of `--include-private`.
An entry is named by the time the recording ended (UTC) and by its kind, such as
`20261205-025054-time`. Saving the same report again replaces the earlier entry. Two
reports of a profiler that kept running end at different times, so both are kept. Entries
of older versions, which were named by the start, get their new name with the next save. A
report that does not say when it was made cannot be saved.

The normal output stays as it is, and the note that it was saved goes to the error output,
so `--json --save survival` still prints clean JSON. `--save` is refused together with
`--thread`, `--tick-threads`, `--limit`, `--ours`, `--include-private`, `--explain`, `--find`,
`--at`, `--flags` and `scan`: what they make is not the whole result, or not the safe one.

## Look

```bash
tickdoctor history                     # servers, with number of results and dates
tickdoctor history survival            # figures, trend lines and what changed
tickdoctor history survival --json     # the same as data, with every report
```

The table shows the newest 10 reports, newest last. An AI agent sees the same with the tool
[`server_history`](result.md#for-ai-agents), which can neither save nor delete.

- **A trend is not a comparison.** Nothing here says that something got better or
  worse, or why. When player counts differ a lot, it says that the figures cannot
  be read as a trend.
- **Costs are lined up between recordings of the same kind only.** A problem that a
  report does not list leaves a gap, which is not a cost of 0.
- **A plugin is one line**, with all its methods and waits, as in a comparison.
- **What changed** covers plugins or mods, settings and game rules, memory flags,
  Java, server software and the processor. What a report does not hold is unknown
  and not counted as removed.
- **TickDoctor changes too.** Where the code or rules that judged two
  neighbouring reports differ, or may differ, the trend says so.

## Compare

`history survival` ends with a command that compares the newest two of the shown results
that can be compared. When no two can, it says why:

```bash
tickdoctor compare saved:survival/20261205-025054-time saved:survival/20261212-025054-time
```

`saved:<server>/<id>` works wherever `compare` or a tool of the MCP server takes a report.

Two results are only compared when the same state of TickDoctor judged both, since a
different one can find other costs in the same report. After an update of TickDoctor, or
of your own packages in config.json, compare the original reports again. The history still
shows the older results.

## Delete

```bash
tickdoctor history survival --delete 20261205-025054-time
tickdoctor history survival --delete-all
```

There is no question back. Only files TickDoctor wrote are removed, and it says
which.

## Files

`~/.tickdoctor/history/<server>/`, one JSON file for each report. Set
`TICKDOCTOR_HOME` to use another folder in place of `~/.tickdoctor`.

A file holds the [JSON result](result.md) and when it was saved. `analysis` in the result
is a short hash of the code and rules that judged the report. A file that cannot be read is skipped with a note
that names it.

**Saved results hold world names and the coordinates of crowded places**, like
every [result](result.md#what-is-left-out). Do not hand the folder to people who
must not know where a farm or base is.
