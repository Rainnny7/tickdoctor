/**
 * Plugins that were seen doing what can lead to a cost of the server.
 *
 * Comparing items is the one case with a plain link: it costs time only once
 * something swapped an item for an equal copy, and the methods that write items are
 * in the report. Which of them wrote such a copy is not, so these are suspects.
 *
 * @author Braydon (Rainnny)
 */
import type { Forest } from './forest.ts';
import { isSpark, shortMethod, type FrameTable } from './frames.ts';
import type { Pick } from './pick.ts';
import type { Suspects } from './types.ts';

/** Calls of a plugin that put an item into an inventory, or change what an item says. */
const WRITES_ITEMS = new RegExp([
    /Craft(Inventory\w*|PlayerInventory|EntityEquipment)#(set|add|remove)\w*$/,
    /CraftPlayer#(updateInventory|setItem\w*)$|CraftHuman\w*#setItem\w*$|InventoryView#setItem$/,
    /CraftItemStack#setItemMeta$|ItemStack#(setItemMeta|editMeta|editPersistentDataContainer)$/,
    /AbstractContainerMenu#(setItem|setCarried|sendAllDataToRemote)$/,
].map(({ source }) => source).join('|'));

const MAX_SUSPECTS = 5;
/** Percent of the group. Less than this was hardly seen. */
const LEAST_PERCENT = 0.05;

/** Who was seen doing what can cause this problem. Null when there is no plain link, or nobody was seen. */
export function suspectsOf(pick: Pick, forest: Forest, table: FrameTable): Suspects | null {
    if (pick.area !== 'item-comparison' || forest.total <= 0) {
        return null;
    }
    const writes = table.frames.map(({ key }) => WRITES_ITEMS.test(key));
    const found = new Map<number, number>();
    for (let i = 0; i < forest.count; i++) {
        if (!writes[forest.frame[i]!]) {
            continue;
        }
        let up = i;
        while (up >= 0 && table.frames[forest.frame[up]!]!.plugin < 0) {
            up = forest.parent[up]!;
        }
        if (up >= 0) {
            let cost = 0;
            for (let j = i; j < forest.end[i]!; j++) {
                cost += forest.cost[j]!;
            }
            const method = table.frames[forest.frame[up]!]!.keyId;
            found.set(method, (found.get(method) ?? 0) + cost);
        }
        // what a write calls is part of it
        i = forest.end[i]! - 1;
    }
    const ranked = [...found]
        .map(([method, cost]) => ({ name: shortMethod(table.frames[method]!), plugin: table.plugins[table.frames[method]!.plugin]!.name, percent: (cost / forest.total) * 100 }))
        .filter(({ plugin, percent }) => percent >= LEAST_PERCENT && !isSpark(plugin))
        .sort((a, b) => b.percent - a.percent)
        .slice(0, MAX_SUSPECTS);
    return ranked.length ? {
        text: 'These methods of plugins were seen writing items, which is what can start this cost. They are suspects only: the report does not show whether an item was replaced by an equal copy. The percentages are what the writing itself takes, and a cheap write can cause many comparisons.',
        found: ranked,
    } : null;
}
