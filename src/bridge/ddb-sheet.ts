// Text projections of the character-service v5 sheet: actions, features and spells. Everything
// here is pure and reads the sheet rtGetRawCharacter already fetches.
//
// Field names were checked against five captured v5 sheets (2026-12-23), which corrected
// docs/beyond20-primitives.md: the raw sheet has NO `attacks[]` (that is Avrae's own model), and
// `actions` is an object of buckets (race/class/background/item/feat), not a list. Resolved
// attacks come from SCDS instead (ddb-scds.ts).

import { decodeEntities, htmlToText } from "./html.js";

const ACTIVATIONS: Record<number, string> = {
  1: "action", 2: "no action", 3: "bonus action", 4: "reaction", 6: "minute", 7: "hour", 8: "special",
};
const ABILITIES: Record<number, string> = { 1: "str", 2: "dex", 3: "con", 4: "int", 5: "wis", 6: "cha" };
const COMPONENTS: Record<number, string> = { 1: "V", 2: "S", 3: "M" };

// An id missing from the table is shown as itself rather than dropped.
function activationLabel(type: number | null | undefined): string | null {
  return type == null ? null : ACTIVATIONS[type] ?? `activation type ${type}`;
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export interface SheetAction {
  name: string;
  source: string;                  // race | class | background | item | feat | custom
  activationType: string | null;
  saveStat?: string | null;
  saveDc?: number | null;          // only a DC fixed on the action; a computed one is not on the sheet
  description?: string;
}

export function characterActions(raw: any, full = false): SheetAction[] {
  const map = (a: any, source: string, activationType: number | null | undefined): SheetAction => ({
    name: decodeEntities(a.name ?? ""),
    source,
    activationType: activationLabel(activationType),
    ...(full ? {
      saveStat: ABILITIES[a.saveStatId] ?? null,
      saveDc: a.fixedSaveDc ?? null,
      description: htmlToText(a.description || a.snippet),
    } : {}),
  });
  const granted = Object.entries(raw.actions ?? {}).flatMap(([source, list]) =>
    ((list ?? []) as any[]).map((a) => map(a, source, a.activation?.activationType)));
  // customActions carry activationType flat on the entry, unlike the buckets above.
  const custom = ((raw.customActions ?? []) as any[]).map((a) => map(a, "custom", a.activationType));
  return [...granted, ...custom];
}

export interface SheetFeature {
  name: string;
  source: "class" | "feat" | "race";
  className?: string;
  /** A pick made within a class feature (a fighting style, invocation, maneuver, …). */
  chosenOption?: true;
  description?: string;
}

/**
 * Features the character HAS. The sheet lists every feature of the class up to level 20, so
 * anything above the character's level in that class is left out, as are entries DDB hides from
 * its own sheet. `classFeatures` already includes the subclass's.
 */
export function characterFeatures(raw: any, full = false): SheetFeature[] {
  const map = (def: any, rest: Omit<SheetFeature, "name" | "description">): SheetFeature => ({
    name: decodeEntities(def.name ?? ""),
    ...rest,
    ...(full ? { description: htmlToText(def.description || def.snippet) } : {}),
  });
  const visible = (x: any) => x.definition && !x.definition.hideInSheet;
  // Setting-book systems (Dark Bargain, Faction Renown, …) sit on every sheet as "disguise" feats with
  // unanswered choices. The character has one only once a choice is made (Weapon Mastery works this way).
  const taken = (f: any) => {
    if (!(f.definition.categories ?? []).some((c: any) => c.tagName === "__DISGUISE_FEAT")) return true;
    const choices = ((raw.choices?.feat ?? []) as any[]).filter((c) => c.componentId === f.definition.id);
    return !choices.length || choices.some((c) => c.optionValue != null);
  };
  return [
    ...((raw.classes ?? []) as any[]).flatMap((c) => ((c.classFeatures ?? []) as any[])
      .filter((f) => visible(f) && (f.definition.requiredLevel ?? 0) <= c.level)
      .map((f) => map(f.definition, { source: "class", className: c.definition?.name }))),
    ...((raw.options?.class ?? []) as any[]).filter(visible).map((o) => map(o.definition, { source: "class", chosenOption: true })),
    ...((raw.feats ?? []) as any[]).filter((f) => visible(f) && taken(f)).map((f) => map(f.definition, { source: "feat" })),
    ...((raw.race?.racialTraits ?? []) as any[]).filter(visible).map((t) => map(t.definition, { source: "race" })),
  ];
}

export interface SheetSpell { definition: any; source: string; prepared: boolean }

/** Every spell on the sheet: class lists plus those granted by race, class features, items and feats. */
export function characterSpells(raw: any): SheetSpell[] {
  const map = (s: any, source: string): SheetSpell =>
    ({ definition: s.definition, source, prepared: Boolean(s.prepared || s.alwaysPrepared) });
  return [
    ...((raw.classSpells ?? []) as any[]).flatMap((c) => ((c.spells ?? []) as any[]).map((s) => map(s, "class"))),
    ...Object.entries(raw.spells ?? {}).flatMap(([source, list]) => ((list ?? []) as any[]).map((s) => map(s, source))),
  ].filter((s) => s.definition?.name);
}

export interface SpellText {
  id: number;
  name: string;
  level: number;                   // 0 = cantrip
  school: string;
  castingTime: string | null;
  range: string;
  components: string;
  duration: string;
  concentration: boolean;
  ritual: boolean;
  homebrew: boolean;
  legacy: boolean;                 // the 2014 version of a spell that has a 2024 one
  text: string;                    // includes the "at higher levels" paragraph, as printed
}

export function renderSpell(def: any): SpellText {
  const { activation, range, duration } = def;
  const type = activationLabel(activation?.activationType);
  const unit = duration?.durationUnit ? plural(duration.durationInterval, String(duration.durationUnit).toLowerCase()) : "";
  const reach = [range?.origin, range?.rangeValue ? `${range.rangeValue} ft.` : ""].filter(Boolean).join(" ");
  const area = range?.aoeValue ? ` (${range.aoeValue}-ft. ${String(range.aoeType ?? "area").toLowerCase()})` : "";
  const time = type && activation.activationTime ? plural(activation.activationTime, type) : type;
  // A reaction's trigger ("which you take when you are hit…") is stored apart from the body text.
  const trigger = def.castingTimeDescription ? htmlToText(def.castingTimeDescription) : "";
  const materials = def.componentsDescription ? ` (${htmlToText(def.componentsDescription)})` : "";
  return {
    id: def.id,
    name: decodeEntities(def.name),
    level: def.level,
    school: def.school,
    castingTime: [time, trigger].filter(Boolean).join(", ") || null,
    range: reach + area,
    components: ((def.components ?? []) as number[]).map((c) => COMPONENTS[c] ?? `#${c}`).join(", ") + materials,
    duration: duration?.durationType === "Concentration" ? `Concentration, up to ${unit}`
      : duration?.durationType === "Time" ? unit
      : duration?.durationType ?? "",
    concentration: Boolean(def.concentration),
    ritual: Boolean(def.ritual),
    homebrew: Boolean(def.isHomebrew),
    legacy: Boolean(def.isLegacy),
    text: htmlToText(def.description),
  };
}
