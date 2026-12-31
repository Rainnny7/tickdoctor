/**
 * Names of methods as a report should show them, without what the JVM makes up
 * on every run.
 *
 * @author Braydon (Rainnny)
 */

/**
 * JVM hidden classes carry a per-definition address suffix. Paper generates
 * event executors this way since 1.21.4, so `MethodHandleEventExecutorTemplate`
 * appears with a DIFFERENT address per registered listener and per restart.
 * Aggregating on the raw name shatters one logical frame into hundreds: 961
 * classes read as 2,345 on one report. Lambdas have the same problem.
 *
 * The JVM writes `Foo/0x00007f2a1c3d4e50`. async-profiler reports have
 * `Foo.0x...`, because spark turns every slash in a class name into a dot. No
 * package segment can start with a digit, so the dot form is just as certain.
 */
const HIDDEN_CLASS = /[./+]0x[0-9a-f]+/gi;
/** `$$Lambda`, then a counter, then on Java 8 a decimal id where newer JVMs put the address. */
const LAMBDA_SUFFIX = /\$\$Lambda(\$\d+)?([./]\d+)?/g;

/** The class name without the parts the JVM makes up per run. */
export function canonicalClass(className: string): string {
    if (!className.includes('0x') && !className.includes('$$Lambda')) {
        return className;
    }
    // `$$` in a replacement string prints one dollar, hence four
    return className.replace(HIDDEN_CLASS, '').replace(LAMBDA_SUFFIX, '$$$$Lambda');
}

/**
 * `class#method` without the numbers that compilers and code generators count up,
 * so that one place in the code keeps its name in another build or after a restart.
 */
export function stableName(key: string): string {
    return key
        .replace(/#lambda\$(.+?)\$\d+$/, '#$1')
        .replace(/\$lambda\$\d+$/, '')
        .replace(/(\$|_closure|\$Proxy|(?:Generated|Accessor|Executor)\w*?)\d+(?=[$#.]|$)/g, '$1');
}

/** `class#method` without the package, as people say it. */
export const shortName = (key: string): string => key.slice(key.lastIndexOf('.', key.includes('#') ? key.indexOf('#') : key.length) + 1);
