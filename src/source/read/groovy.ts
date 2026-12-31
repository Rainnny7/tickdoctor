/**
 * Reads Groovy, and any other language, line by line.
 *
 * Only declarations that begin a line are seen, and names of classes inside others
 * are not known. That is less than what is done for Java and Kotlin, so nothing here
 * says that a line from a report is wrong.
 *
 * @author Braydon (Rainnny)
 */

const TYPE_DECLARATION =
    /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|static|final|abstract|sealed|open|data|internal)\s+)*(?:class|interface|enum|trait|object|record)\s+([A-Za-z_]\w*)/;
const PACKAGE_DECLARATION = /^\s*package\s+([\w.]+)/;

/** The lines of a file, however they end. */
export const linesOf = (text: string): string[] => text.split(/\r?\n/);

/** The classes a file declares, by name with the package, and their lines. */
export function groovyTypes(lines: string[]): Map<string, number> {
    const types = new Map<string, number>();
    let packageName = '';
    lines.forEach((line, i) => {
        const declaredPackage = packageName ? null : PACKAGE_DECLARATION.exec(line);
        const type = TYPE_DECLARATION.exec(line);
        if (declaredPackage) {
            packageName = declaredPackage[1]!;
        } else if (type) {
            const name = packageName ? `${packageName}.${type[1]}` : type[1]!;
            types.set(name, types.get(name) ?? i + 1);
        }
    });
    return types;
}

function methodDeclaration(name: string): RegExp {
    return new RegExp(
        '^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*' +
            '(?:(?:public|private|protected|static|final|abstract|synchronized|native|default)\\s+)*' +
            '(?:<[^>]*>\\s+)?' +
            '(?:def\\s+(?:[\\w.<>\\[\\]?]+\\s+)?|(?!(?:return|new|throw|else|yield|await|case|assert|if|while|for|in|is|as)\\s)[\\w.<>\\[\\]?,]+\\s+)' +
            `${name.replace(/[^\w]/g, '\\$&')}\\s*\\(`,
    );
}

/** The line that declares a method, or null. The class's own body comes first, since a file can hold several. */
export function groovyMethod(lines: string[], classLine: number, methodName: string): number | null {
    if (methodName.startsWith('<')) {
        return null;
    }
    const name = methodName.replace(/^(?:lambda|access)\$/, '').split('$')[0];
    if (!name) {
        return null;
    }
    const declaration = methodDeclaration(name);
    const below = lines.findIndex((line, i) => i >= classLine - 1 && declaration.test(line));
    const found = below >= 0 ? below : lines.findIndex((line) => declaration.test(line));
    return found < 0 ? null : found + 1;
}
