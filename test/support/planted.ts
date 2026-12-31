/**
 * Fills every field that spark's schema allows, so a test can plant something in
 * each text and see where it comes out again. A field added to the schema later is
 * filled too, without a change here.
 *
 * @author Braydon (Rainnny)
 */
import protobuf from 'protobufjs/light.js';
import { SCHEMA } from '../../src/core/format/schema.ts';

const ROOT = protobuf.Root.fromJSON(SCHEMA);
ROOT.resolveAll();

/** Makes the text for a field, named like `metadata.sources{key}` or `threads[].name`. */
export type Plant = (field: string) => string;

function valueOf(field: protobuf.Field, path: string, plant: Plant): unknown {
    const { resolvedType } = field;
    if (resolvedType instanceof protobuf.Enum) {
        // 0 is the default, which looks like a field nobody filled
        return Math.max(...Object.values(resolvedType.values));
    }
    if (resolvedType instanceof protobuf.Type) {
        return filled(resolvedType, `${path}.`, plant);
    }
    return field.type === 'string' ? plant(path) : field.type === 'bool' ? false : 1;
}

function filled(type: protobuf.Type, prefix: string, plant: Plant): Record<string, unknown> {
    return Object.fromEntries(type.fieldsArray.map((field) => {
        const path = `${prefix}${field.name}`;
        if (field instanceof protobuf.MapField) {
            const key = field.keyType === 'string' ? plant(`${path}{key}`) : 1;
            return [field.name, { [key]: valueOf(field, `${path}{}`, plant) }];
        }
        return [field.name, field.repeated ? [valueOf(field, `${path}[]`, plant)] : valueOf(field, path, plant)];
    }));
}

/** A message of this type with every field set. */
export const planted = (message: string, plant: Plant): Record<string, any> => filled(ROOT.lookupType(message), '', plant);

/** The names of all text fields of a message. */
export function textFields(message: string): string[] {
    const fields: string[] = [];
    planted(message, (field) => {
        fields.push(field);
        return field;
    });
    return fields;
}
