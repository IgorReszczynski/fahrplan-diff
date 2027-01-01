import type { Geometry, Topology } from "./map-types.ts";

export type Line = number[];
export type Polygon = Line[];
export type Part = keyof Topology["objects"];

function decode({ arcs, transform }: Topology): Line[] {
  return arcs.map((arc) => {
    const line: Line = [];
    let east = 0;
    let north = 0;
    for (const [x, y] of arc) {
      if (transform) {
        east += x;
        north += y;
        line.push(east * transform.scale[0] + transform.translate[0], north * transform.scale[1] + transform.translate[1]);
      } else line.push(x, y);
    }
    return line;
  });
}

const numberOf = (arc: number) => (arc < 0 ? ~arc : arc);

function polygonsOf(geometry: Geometry): number[][][] {
  return geometry.type === "Polygon" ? [geometry.arcs as number[][]] : (geometry.arcs as number[][][]);
}

export function arcsOf(geometry: Geometry): number[] {
  return polygonsOf(geometry).flat(2).map(numberOf);
}

export class Borders {
  readonly #arcs: Line[];
  readonly #objects: Topology["objects"];

  constructor(topology: Topology) {
    this.#arcs = decode(topology);
    this.#objects = topology.objects;
  }

  #line(arc: number): Line {
    const line = this.#arcs[numberOf(arc)];
    if (!line) throw new Error(`Grenzlinie fehlt: ${arc}`);
    return line;
  }

  #ring(arcs: number[]): Line {
    const ring: Line = [];
    for (const arc of arcs) {
      const line = this.#line(arc);
      const from = ring.length === 0 ? 0 : 2;
      if (arc >= 0) for (let at = from; at < line.length; at++) ring.push(line[at]!);
      else for (let at = line.length - 2 - from; at >= 0; at -= 2) ring.push(line[at]!, line[at + 1]!);
    }
    return ring;
  }

  polygons(part: Part): Map<string, Polygon[]> {
    return new Map(this.#objects[part].geometries.map((geometry, position) => [String(geometry.id ?? position), polygonsOf(geometry).map((polygon) => polygon.map((ring) => this.#ring(ring)))]));
  }

  polygon(part: Part, id: string): Polygon[] {
    const geometry = this.#objects[part].geometries.find((one) => String(one.id) === id);
    if (!geometry) throw new Error(`Grenze fehlt: ${id}`);
    return polygonsOf(geometry).map((polygon) => polygon.map((ring) => this.#ring(ring)));
  }

  shared(part: Part, times: 1 | 2): Line[] {
    const uses = new Map<number, number>();
    for (const geometry of this.#objects[part].geometries) for (const arc of arcsOf(geometry)) uses.set(arc, (uses.get(arc) ?? 0) + 1);
    return [...uses].filter(([, count]) => count === times).map(([arc]) => this.#line(arc));
  }

  lines(part: Part, wanted: (id: string) => boolean): Line[] {
    const arcs = new Set(this.#objects[part].geometries.filter(({ id }) => wanted(String(id))).flatMap(arcsOf));
    return [...arcs].map((arc) => this.#line(arc));
  }
}

export function contains(polygons: Polygon[], east: number, north: number): boolean {
  let inside = false;
  for (const ring of polygons.flat()) {
    for (let at = 0, before = ring.length - 2; at < ring.length; before = at, at += 2) {
      const [x, y, fromX, fromY] = [ring[at]!, ring[at + 1]!, ring[before]!, ring[before + 1]!];
      if (y > north !== fromY > north && east < ((fromX - x) * (north - y)) / (fromY - y) + x) inside = !inside;
    }
  }
  return inside;
}
