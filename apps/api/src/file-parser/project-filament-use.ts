/**
 * Which filaments an unsliced Orca / Bambu project uses, read from
 * `Metadata/model_settings.config` (pure). A sliced plate says so in its
 * G-code or slice_info; an unsliced one only through its objects:
 *
 *   <object id="3"> <metadata key="extruder" value="1"/>          the object's filament
 *     <part id="2"> <metadata key="extruder" value="2"/>          a part on another one
 *   <plate> <metadata key="plater_id" value="1"/>
 *     <model_instance> <metadata key="object_id" value="3"/>      what the plate holds
 *
 * Extruder numbers are 1-based; the result is 0-based slot indexes. A part
 * without its own extruder (or 0) prints with its object's. Painted meshes
 * may use any filament, so `paintedFilaments` (the project's filament count
 * when anything is painted, else 0) adds every slot.
 */

export interface PlateFilamentUse {
  /** Slot indexes used, ascending. */
  extruders: number[];
  /** Object instances on the plate (each a unit on a multi-unit plate). */
  instances: number;
}

const meta = (block: string, key: string): string | null =>
  new RegExp(`<metadata\\s+key="${key}"\\s+value="([^"]*)"`).exec(block)?.[1] ?? null;

const extruderOf = (block: string): number | null => {
  const n = Number(meta(block, 'extruder'));
  return Number.isInteger(n) && n >= 1 && n <= 64 ? n : null;
};

export function projectFilamentUse(xml: string, paintedFilaments = 0): { forPlate: (plateIndex: number) => PlateFilamentUse } {
  const objects = new Map<string, Set<number>>();
  for (const m of xml.matchAll(/<object\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    const [, id, body] = m;
    const head = body.split(/<part\b/)[0];
    const own = extruderOf(head) ?? 1;
    const used = new Set<number>();
    const parts = [...body.matchAll(/<part\b[^>]*>([\s\S]*?)<\/part>/g)];
    if (!parts.length) used.add(own);
    for (const p of parts) used.add(extruderOf(p[1]) ?? own);
    objects.set(id, used);
  }
  const plates = new Map<number, string[]>();
  for (const m of xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
    const index = Number(meta(m[1], 'plater_id'));
    if (!Number.isInteger(index)) continue;
    const ids = [...m[1].matchAll(/<model_instance>([\s\S]*?)<\/model_instance>/g)].map((i) => meta(i[1], 'object_id')).filter((x): x is string => !!x);
    plates.set(index, ids);
  }
  const painted = Number.isInteger(paintedFilaments) && paintedFilaments > 0 ? paintedFilaments : 0;

  return {
    forPlate(plateIndex: number): PlateFilamentUse {
      // A project with no plate sections holds every object on its one plate.
      const ids = plates.size ? plates.get(plateIndex) ?? [] : [...objects.keys()];
      const used = new Set<number>();
      for (const id of ids) for (const e of objects.get(id) ?? []) used.add(e - 1);
      if (painted && ids.length) for (let i = 0; i < painted; i++) used.add(i);
      return { extruders: [...used].sort((a, b) => a - b), instances: plates.size ? ids.length : 0 };
    },
  };
}
