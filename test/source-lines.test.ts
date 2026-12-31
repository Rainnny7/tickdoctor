/**
 * From a stack frame to a line of Java, Kotlin or Groovy, with the names that compilers give things.
 *
 * The expected lines are marked in the source with a comment such as `// @open`. The
 * names of classes and methods are those that javac 21 and kotlinc 2 write.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SourceLookup } from '../src/core/format/source.ts';
import { buildIndex, sourceLookup } from '../src/source/source.ts';
import { sourceFrameAt } from '../src/core/tree/calltree.ts';
import { treesOf, type RawNode } from './support/raw.ts';
import { withProject } from './support/source-project.ts';

const markOf = (text: string, mark: string): number => {
    const line = text.split('\n').findIndex((entry) => entry.endsWith(`// @${mark}`)) + 1;
    assert.ok(line > 0, `the source has the mark ${mark}`);
    return line;
};

/** `Class#method(descriptor` or `Class#method:line`, the mark, and what the note says if there is one. */
type Expected = [frame: string, mark: string, note?: RegExp];

async function locate(lookup: SourceLookup, frame: string): ReturnType<SourceLookup['locate']> {
    const [, className, methodName, line, descriptor] = /^([^#]+)#([^(:]+)(?::(\d+))?(\(.*)?$/.exec(frame)!;
    return lookup.locate({ className: className!, methodName: methodName!, line: Number(line ?? 0), descriptor: descriptor ?? '' });
}

async function check(path: string, text: string, expected: Expected[]): Promise<void> {
    await withProject({ [path]: text }, async ({ config }) => {
        const lookup = sourceLookup(config, await buildIndex(config));
        for (const [frame, mark, note] of expected) {
            const found = await locate(lookup, frame);
            assert.equal(found?.line, markOf(text, mark), frame);
            assert.match(found!.note ?? '', note ?? /^$/, frame);
        }
    });
}

const MENU = `package shop;

/* class Fake { void open() { */
public class Menu<T extends Comparable<T>> { // @Menu
    static final Map<String, Integer> PRICES = new HashMap<>(); // @static
    static { PRICES.put("}", 1); }
    private int count = 3;

    public Menu() { this(1); } // @Menu()

    @SuppressWarnings({"unchecked", "{"})
    public Menu( // @Menu(int)
        int size // void open(
    ) {
        count = size;
    }

    static int cost(int amount) { return amount * 2; } // @cost(int)
    static int cost(int[]... amounts) { return amounts.length; } // @cost(int[][])
    static int cost(Map.Entry<String, int[]> entry, final int left[]) { // @cost(entry)
        return left.length;
    }
    T pick(T value) { return value; } // @pick

    void open() { // @open
        String text = """
            } void close() {
            """;
        items.forEach(item -> {
            show(item); // @show
        });
        new Thread(new Runnable() {
            public void run() { show(null); } // @run
        }).start();
        class Page { void turn() { count++; } } // @turn
        new Page().turn();
    }
    void close() { char brace = '{'; } // @close

    enum Kind {
        SMALL {
            @Override int slots() { return 9; } // @small
        },
        LARGE {
            @Override int slots() { return 54; } // @large
        };
        abstract int slots();
    }
    record Point(int x, int y) {
        Point { // @Point
            check(x);
        }
        int sum() { return x + y; } // @sum
    }
    interface Closable { default void end() { stop(); } } // @end
}

class Second { void tick() { } } // @tick
`;

test('the names of javac lead to the code that was written', async () => {
    await check('shop/Menu.java', MENU, [
        ['shop.Menu#<clinit>', 'static'],
        ['shop.Menu#pick(Ljava/lang/Comparable;)Ljava/lang/Comparable;', 'pick'],
        ['shop.Menu#open', 'open'],
        ['shop.Menu#lambda$open$0(Ljava/lang/Object;)V', 'open'],
        ['shop.Menu#close', 'close'],
        ['shop.Menu$1#run', 'run'],
        ['shop.Menu$1Page#turn', 'turn'],
        ['shop.Menu$Kind$1#slots', 'small'],
        ['shop.Menu$Kind$2#slots', 'large'],
        ['shop.Menu$Point#<init>(II)V', 'Point'],
        ['shop.Menu$Point#sum', 'sum'],
        ['shop.Menu$Closable#end', 'end'],
        ['shop.Second#tick', 'tick'],
        ['shop.Menu#access$000', 'Menu'],
        ['shop.Menu#vanished', 'Menu', /does not declare this method/],
    ]);
});

test('overloads are told apart by the descriptor, else by the line, else the result says so', async () => {
    const inside = markOf(MENU, 'cost(entry)') + 1;
    await check('shop/Menu.java', MENU, [
        ['shop.Menu#<init>()V', 'Menu()'],
        ['shop.Menu#<init>(I)V', 'Menu(int)'],
        ['shop.Menu#cost(I)I', 'cost(int)'],
        ['shop.Menu#cost([[I)I', 'cost(int[][])'],
        ['shop.Menu#cost(Ljava/util/Map$Entry;[I)I', 'cost(entry)'],
        [`shop.Menu#cost:${markOf(MENU, 'cost(int[][])')}`, 'cost(int[][])'],
        ['shop.Menu#cost', 'cost(int)', /^one of 3 methods/],
    ]);
    await withProject({ 'shop/Menu.java': MENU }, async ({ config }) => {
        const found = await locate(sourceLookup(config, await buildIndex(config)), `shop.Menu#cost:${inside}`);
        assert.deepEqual([found!.line, found!.note, found!.repoPath], [inside, null, 'shop/shop/Menu.java']);
    });
});

test('a line outside the method means another version of the source, and is not shown', async () => {
    const elsewhere = markOf(MENU, 'close');
    await check('shop/Menu.java', MENU, [
        [`shop.Menu#lambda$open$0:${markOf(MENU, 'show')}`, 'show'],
        [`shop.Menu#open:${elsewhere}`, 'open', new RegExp(`line ${elsewhere}, .*not the version that ran`)],
        ['shop.Menu#close:9000', 'close', /not the version that ran/],
    ]);
});

const TOOLS = `@file:JvmName("Tools")
package shop

typealias Handler = (String) -> Unit

@JvmInline value class Money(val cents: Long) {
    operator fun plus(other: Money) = Money(cents + other.cents) // @plus
}
var counter: Int = 0
    get() = field + 1 // @getCounter
    set(value) { // @setCounter
        field = value
    }
fun pay(amount: Money): Long = amount.cents // @pay(Money)
fun pay(amount: Long): Long = amount // @pay(Long)
fun String.shout(times: Int = 1): String = "\${if (times > 1) "{" else "}"} fun hidden() {" // @shout
suspend fun load(id: Int): String { // @load
    delay(id)
    return "$id"
}
interface Shape {
    fun describe(): String = "a shape" // @describe
}
data class Box(val side: Double) : Shape { // @Box
    val area get() = side * side // @area
    internal fun open(handler: Handler) { // @open
        listOf(1).forEach { handler("x") }
        val task = Runnable {
            println(side)
        }
        val job = object : Runnable {
            override fun run() { println("x") } // @run
        }
    }
    companion object {
        @JvmStatic fun unit() = Box(1.0) // @unit
    }
}
object Registry {
    fun add(name: String) = apply { // @add
        names += name
    }
}
`;

test('the names of kotlinc lead to the code that was written', async () => {
    await check('shop/tools.kt', TOOLS, [
        ['shop.Tools#getCounter', 'getCounter'],
        ['shop.Tools#setCounter(I)V', 'setCounter'],
        ['shop.Tools#shout(Ljava/lang/String;I)Ljava/lang/String;', 'shout'],
        ['shop.Tools#shout$default(Ljava/lang/String;IILjava/lang/Object;)Ljava/lang/String;', 'shout'],
        ['shop.Tools#pay(J)J', 'pay(Long)'],
        ['shop.Tools#pay-aBc12_d(J)J', 'pay(Money)'],
        ['shop.Tools#load(ILkotlin/coroutines/Continuation;)Ljava/lang/Object;', 'load'],
        ['shop.Tools$load$1#invokeSuspend', 'load'],
        ['shop.Money#plus-aBc12_d(JJ)J', 'plus'],
        ['shop.Shape$DefaultImpls#describe', 'describe'],
        ['shop.Box#getArea', 'area'],
        ['shop.Box#open$my_module', 'open'],
        ['shop.Box#open$lambda$1', 'open'],
        ['shop.Box$open$job$1#run', 'run'],
        ['shop.Box$Companion#unit', 'unit'],
        ['shop.Box#unit', 'unit'],
        ['shop.Registry#add', 'add'],
        ['shop.Box#getArea:9000', 'area', /past the end of this file/],
    ]);
});

test('Groovy is still read a line at a time', async () => {
    const text = `package shop
class Jobs { // @Jobs
    static void main(String[] args) {
        send(1)
    }
    static void send(int count) {} // @send
}
`;
    await check('shop/Jobs.groovy', text, [['shop.Jobs#send', 'send'], ['shop.Jobs#missing', 'Jobs'], ['shop.Jobs$_send_closure1#doCall', 'send']]);
});

test('a half-written file gives what can be read, and never an error', async () => {
    const files: Record<string, string> = { 'shop/Empty.java': '', 'shop/Text.java': 'package shop; class Text { String a = "', 'shop/Binary.kt': '\0\uFFFD}}}))"""' };
    for (let length = 0; length < MENU.length; length += 97) {
        files[`cut${length}/Menu.java`] = MENU.slice(0, length);
    }
    for (let length = 0; length < TOOLS.length; length += 97) {
        files[`cut${length}/tools.kt`] = TOOLS.slice(0, length);
    }
    files['shop/Deep.java'] = `package shop; class Deep { int a = ${'('.repeat(50_000)}`;
    files['shop/Open.java'] = 'package shop;\nclass Open {\n    void go() {\n        call(1,\n    }\n    void on() { // @on\n    }\n';
    await withProject(files, async ({ config }) => {
        const lookup = sourceLookup(config, await buildIndex(config));
        assert.equal((await locate(lookup, 'shop.Open#go'))!.line, 3);
        assert.ok(await locate(lookup, 'shop.Text#run'));
        assert.ok(await locate(lookup, 'shop.Menu#open'));
        assert.ok(await locate(lookup, 'shop.Tools#load'));
        assert.equal(await locate(lookup, 'shop.Unknown#run'), null);
    });
});

test('the descriptor in a report gets as far as the lookup', () => {
    const children: Array<RawNode & { method_desc: string }> = [
        { class_name: 'shop.Menu', method_name: 'cost', method_desc: '([[I)I', times: [1] },
        { class_name: 'shop.Menu', method_name: 'cost', method_desc: 'not a descriptor', line_number: 7, times: [1] },
    ];
    const [tree] = treesOf([{ name: 'Server thread', times: [2], children, children_refs: [0, 1] }]);
    const frames = [0, 1].map((node) => sourceFrameAt(tree!, node));
    assert.deepEqual(frames.map(({ descriptor, line }) => [descriptor, line]), [['([[I)I', 0], ['', 7]]);
});
