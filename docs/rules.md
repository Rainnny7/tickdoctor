# How to write a rule

A rule adds knowledge to a cost that a report shows: why it happens and what to do. It never
creates a row in the list by itself, so a rule can be wrong about the fix but not invent a problem.

Write a YAML file like this and pass it with `--rules-file my-rules.yaml`, or list it under
`rulesFiles` in config.json. The built-in ones are in [rules/](../rules), one file per pack, and make good examples. A rule with the id of a built-in one replaces it.

```yaml
pack: my-rules
about: Costs of our own plugins.
applies: { platform: any, minecraft: any }
rules:
  - id: shop-price-lookup
    title: Shop prices read again and again
    tags: [paper]
    applies: { platform: [paper, folia], minecraft: ">=1.21.1 <26.4" }
    when:
      frame: { class: com.example.shop.Prices, method: [load, parse] }
      under: tick
    why: The price list is read from disk for each lookup.
    fix:
      owner: Set `cache-prices` to true in the settings of the shop plugin.
      developer: Read the prices once and keep them.
    source: https://example.com/shop/performance
    checked: 2026-12-30
    examples:
      match: [[com.example.shop.Prices#load, net.minecraft.server.MinecraftServer#tickServer]]
      miss: [[com.example.shop.Prices#load, java.lang.Thread#run]]
```

## Fields

| Field | Meaning |
|---|---|
| `applies` | Server software and Minecraft versions. A rule may override either part of the pack's |
| `when.frame` | A `class`, a `package`, or either with a `method` list or `methodPrefix`. Combine with `any`, `all` and `not` |
| `when.under` | A caller further out must match this too. `tick` stands for the tick loop |
| `when.maxDepth` | How far from the running method the frame may be; 1 is the running method itself |
| `when.wait` | A kind of wait instead of a frame: `lock`, `chunk`, `future`, `database`, `network`, `file`, `other` |
| `fix` | `owner` for people who run the server, `developer` for people who write the code. At least one |
| `gameplay` | A change players feel: `change`, `effect` and `undo` |
| `scan` | Code for `scan` to find: `match`, `except` and `examples`. Written as code, where `*Map` is a name ending in Map, `_` any name, `...` anything, and `"*x*"` text holding x |
| `source`, `checked` | An https link that backs the rule up, and the day it was last checked |
| `examples` | Stacks, running method first, that must and must not match. A rule that fails its own examples is an error |

Files are checked strictly: an unknown field or bad value is an error naming the
file, rule and field. Rules hold no regular expressions, and size and depth are
limited, so a file from a stranger is safe to load. Its text is shown as it is and
its links are never opened.

A frame must name a class and method that really appear in stacks. Check them
against server mappings, library source or a real report. A frame that runs on
every call, such as a safety check, is not evidence that the check failed. Methods
the JIT always inlines are never frames: give those rules only `scan`. Tag a rule
`minecraft` when it uses Minecraft's own class names, which not every report holds.

Two built-in rules also need a fact that stacks do not hold, such as a busy processor. That
part is code, in `src/core/findings/facts.ts`, and a rule file cannot ask for it.

`rules/plugins.yaml` lists plugins that do the same job. Different plugins can share a name,
so each has the `packages` of its code, and no overlap is claimed unless the report confirms
them. A health report shows no code, so there the names decide and the text says so.

## Step by step

1. Get a report that shows the cost, and print the stacks: `tickdoctor YOUR_CODE --stacks`.
2. Pick the frame that proves the cause, not only one that is often there. Every rule should fail
   on a server that does the same thing well.
3. Copy that stack, running method first, into `examples.match`. Under `miss` put the closest
   stack that must not match.
4. Write `why` and `fix` for someone who has not seen the code. Name the exact file and key of a setting.
5. If the change can be felt by players, put it under `gameplay` with its effect and the way back.
6. Run it: `tickdoctor YOUR_CODE --rules-file my-rules.yaml`. Mistakes are reported with file, rule and field.

## Sending a rule to TickDoctor

Open a pull request that adds it to the pack it belongs to. It needs:

- a `source` that backs up the claim: the documentation or the code of the project, not a forum post
- a cost that any server can have. Rules for one server or its own plugins belong in a file of your own
- names that you checked in a real report or the source, for the versions in `applies`
- no private data in the examples: replace the names of your own classes with made-up ones

`npm test` checks every rule against its own examples.
