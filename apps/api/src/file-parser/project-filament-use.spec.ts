import { projectFilamentUse } from './project-filament-use';

const object = (id: number, extruder: number | null, parts: Array<number | null> = []) =>
  `<object id="${id}">${extruder === null ? '' : `<metadata key="extruder" value="${extruder}"/>`}`
  + parts.map((e, i) => `<part id="${i + 1}" subtype="normal_part">${e === null ? '' : `<metadata key="extruder" value="${e}"/>`}</part>`).join('')
  + '</object>';
const plate = (index: number, objectIds: number[]) =>
  `<plate><metadata key="plater_id" value="${index}"/>${objectIds.map((o, i) => `<model_instance><metadata key="object_id" value="${o}"/><metadata key="instance_id" value="${i}"/></model_instance>`).join('')}</plate>`;

describe('projectFilamentUse (unsliced project colours)', () => {
  it('reads the filament of each part: a white base and a gold relief are two slots', () => {
    // The Al Zahraa medallion: one object, base on filament 1, relief on filament 2, 35 on the plate.
    const xml = `<config>${object(3, 1, [1, 2])}${plate(1, Array(35).fill(3))}</config>`;
    expect(projectFilamentUse(xml).forPlate(1)).toEqual({ extruders: [0, 1], instances: 35 });
  });

  it('a part without its own filament prints with its object’s', () => {
    const xml = `<config>${object(1, 3, [null, 3])}${plate(1, [1])}</config>`;
    expect(projectFilamentUse(xml).forPlate(1).extruders).toEqual([2]);
  });

  it('only the objects on the plate count', () => {
    const xml = `<config>${object(1, 1)}${object(2, 4)}${plate(1, [1])}${plate(2, [2, 2])}</config>`;
    const use = projectFilamentUse(xml);
    expect(use.forPlate(1)).toEqual({ extruders: [0], instances: 1 });
    expect(use.forPlate(2)).toEqual({ extruders: [3], instances: 2 });
    expect(use.forPlate(3)).toEqual({ extruders: [], instances: 0 });
  });

  it('without plate sections every object is on the one plate', () => {
    const xml = `<config>${object(1, 1)}${object(2, 2)}</config>`;
    expect(projectFilamentUse(xml).forPlate(1)).toEqual({ extruders: [0, 1], instances: 0 });
  });

  it('a painted model may use every filament of the project', () => {
    const xml = `<config>${object(1, 1)}${plate(1, [1])}</config>`;
    expect(projectFilamentUse(xml, 4).forPlate(1).extruders).toEqual([0, 1, 2, 3]);
  });

  it('an object with no extruder at all is filament 1; nonsense values are ignored', () => {
    const xml = `<config>${object(1, null)}${object(2, 0, [99999])}${plate(1, [1, 2])}</config>`;
    expect(projectFilamentUse(xml).forPlate(1).extruders).toEqual([0]);
  });
});
