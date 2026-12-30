package com.example.menu

import net.kyori.adventure.text.minimessage.MiniMessage

/**
 * Sample owned source for the tests. test/support/fixture.ts plants a slowdown in
 * buildLore and refers to it by line number, so keep the lines where they are.
 */
class MenuUtils {
    // re-parses every line on every call, which is the planted problem
    static List buildLore(List lore) {
        return lore.each { line -> MiniMessage.miniMessage().deserialize(line) }
    }
}
