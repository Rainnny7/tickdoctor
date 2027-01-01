/**
 * Names the kind of mob a cost belongs to, from the classes in its stack.
 *
 * Much of the work of a mob is in code all mobs share. Where that code calls back
 * into the class of one mob, the stack shows which one it was.
 *
 * @author Braydon (Rainnny)
 */
import type { Forest } from './forest.ts';
import { outerClass, shortClass, type FrameTable } from './frames.ts';

/** What stands for shared code with no mob named beneath it. */
export const SHARED_MOB_CODE = 'shared mob code, type not visible';

/** Code that several kinds of mobs, or all entities, run. */
const BASE = /^(Mob|LivingEntity|EntityLiving(Base)?|EntityInsentient|EntityCreature|Entity|PathfinderMob|AgeableMob|Monster|Animal)$/;
/** Packages of the game with one class for each kind. A player is left out: in the work of a mob it is who the mob looks at. */
const CONCRETE = /^net\.minecraft\.(world\.)?entity\.(monster|animal|passive|npc|boss|ambient|decoration|vehicle)\./;
/** Classes beside them that are no kind of mob. */
const NO_KIND = /^(Abstract\w+|Monster|Animal|WaterAnimal|PathfinderMob|AgeableMob|TamableAnimal|ShoulderRidingEntity|Enemy|\w+(Goal|Trades|Tracker|Management|Mob|Able|Utils?|Spawner|Sensor|Task|Seen|Variants?|Type|Part))$/;

/** `EntityZombie` and `Zombie` both read "Zombie". */
export const entityName = (name: string): string => (BASE.test(name) ? SHARED_MOB_CODE : name.replace(/^Entity(?=[A-Z])/, ''));

/** The kind of mob of one sample: the class of `anchor`, or the first one of a single kind beneath it. */
export function createMobNamer(forest: Forest, table: FrameTable): (sample: number, anchor: number) => string {
    /** The kind each method belongs to, or null. */
    const kinds = new Map<number, string | null>();
    const kindOf = (frame: number): string | null => {
        let kind = kinds.get(frame);
        if (kind === undefined) {
            const { className } = table.frames[frame]!;
            // the behaviour of a mob has a class of its own, such as WardenAi
            const name = shortClass(outerClass(className)).replace(/(?<=[a-z])Ai$/, '');
            kinds.set(frame, kind = CONCRETE.test(className) && !NO_KIND.test(name) ? entityName(name) : null);
        }
        return kind;
    };
    return (sample, anchor) => {
        const own = shortClass(outerClass(table.frames[forest.frame[anchor]!]!.className));
        if (!BASE.test(own)) {
            return entityName(own);
        }
        let found: string | null = null;
        for (let up = sample; up > anchor; up = forest.parent[up]!) {
            found = kindOf(forest.frame[up]!) ?? found;
        }
        return found ?? SHARED_MOB_CODE;
    };
}
