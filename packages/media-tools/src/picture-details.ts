import type { Metadata, Sharp } from 'sharp';

type Directory = 'IFD0' | 'IFD2' | 'IFD3';
type Details = Partial<Record<Directory, Record<string, string>>>;
interface Tag { name: string; group: 'camera' | 'place' | 'copyright'; xmp: string }

export interface DetailChoices { keepCamera?: boolean; keepPlace?: boolean; keepCopyright?: boolean }

function tags(group: Tag['group'], prefix: string, names: Record<number, string>): [number, Tag][] {
  return Object.entries(names).map(([id, name]) => [Number(id), { name, group, xmp: `${prefix}:${name}` }]);
}

// Only what is listed here can reach a result. Maker notes and serial numbers are left out on
// purpose: they can hold a place or point to a person.
const known: Record<Directory, Map<number, Tag>> = {
  IFD0: new Map([
    ...tags('camera', 'tiff', { 0x010f: 'Make', 0x0110: 'Model', 0x0131: 'Software', 0x0132: 'DateTime' }),
    ...tags('copyright', 'tiff', { 0x013b: 'Artist', 0x8298: 'Copyright' }),
  ]),
  IFD2: new Map(tags('camera', 'exif', {
    0x829a: 'ExposureTime', 0x829d: 'FNumber', 0x8822: 'ExposureProgram', 0x8827: 'ISOSpeedRatings',
    0x9003: 'DateTimeOriginal', 0x9004: 'DateTimeDigitized', 0x9010: 'OffsetTime', 0x9011: 'OffsetTimeOriginal',
    0x9201: 'ShutterSpeedValue', 0x9202: 'ApertureValue', 0x9204: 'ExposureBiasValue', 0x9207: 'MeteringMode',
    0x9209: 'Flash', 0x920a: 'FocalLength', 0xa403: 'WhiteBalance', 0xa405: 'FocalLengthIn35mmFilm',
    0xa432: 'LensSpecification', 0xa433: 'LensMake', 0xa434: 'LensModel',
  })),
  IFD3: new Map(tags('place', 'exif', {
    0x01: 'GPSLatitudeRef', 0x02: 'GPSLatitude', 0x03: 'GPSLongitudeRef', 0x04: 'GPSLongitude',
    0x05: 'GPSAltitudeRef', 0x06: 'GPSAltitude', 0x07: 'GPSTimeStamp', 0x10: 'GPSImgDirectionRef',
    0x11: 'GPSImgDirection', 0x1d: 'GPSDateStamp',
  })),
};

/** Reads the listed tags out of a raw EXIF block. A damaged block gives what could be read. */
export function readDetails(exif: Buffer | undefined): Details {
  const details: Details = {};
  if (!exif) return details;
  const block = exif.toString('latin1', 0, 4) === 'Exif' ? exif.subarray(6) : exif;
  const little = block.toString('latin1', 0, 2) === 'II';
  const short = (at: number) => (little ? block.readUInt16LE(at) : block.readUInt16BE(at));
  const long = (at: number) => (little ? block.readUInt32LE(at) : block.readUInt32BE(at));
  const signed = (at: number) => (little ? block.readInt32LE(at) : block.readInt32BE(at));
  const readers: Record<number, [size: number, read: (at: number) => string | number]> = {
    1: [1, (at) => block.readUInt8(at)], 3: [2, short], 4: [4, long], 9: [4, signed],
    5: [8, (at) => `${long(at)}/${long(at + 4)}`], 10: [8, (at) => `${signed(at)}/${signed(at + 4)}`],
  };

  function readDirectory(directory: Directory, start: number) {
    const count = short(start);
    for (let index = 0; index < count; index++) {
      const entry = start + 2 + index * 12;
      const id = short(entry);
      if (directory === 'IFD0' && id === 0x8769) readSafely('IFD2', long(entry + 8));
      if (directory === 'IFD0' && id === 0x8825) readSafely('IFD3', long(entry + 8));
      const tag = known[directory].get(id);
      const type = short(entry + 2);
      const length = long(entry + 4);
      const reader = readers[type];
      if (!tag || length < 1 || length > 4096 || (type !== 2 && !reader)) continue;
      const size = length * (reader?.[0] ?? 1);
      const at = size > 4 ? long(entry + 8) : entry + 8;
      if (at + size > block.length) continue;
      const value = reader
        ? Array.from({ length }, (_, item) => reader[1](at + item * reader[0])).join(' ')
        : block.toString('utf8', at, at + length).split('\0', 1)[0]!.trim();
      if (value) (details[directory] ??= {})[tag.name] = value;
    }
  }
  function readSafely(directory: Directory, start: number) {
    try { readDirectory(directory, start); } catch { /* The rest of a damaged block is unreadable. */ }
  }
  readSafely('IFD0', block.length > 8 ? long(4) : block.length);
  return details;
}

const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };

/** Editors often write the copyright line and the author to XMP only. */
function fromXmp(xmp: string | undefined, property: string): string | undefined {
  const value = new RegExp(`<dc:${property}>[\\s\\S]*?<rdf:li[^>]*>([^<]+)</rdf:li>`).exec(xmp ?? '')?.[1];
  return value?.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => entities[entity]!).trim() || undefined;
}

export function chosenDetails(metadata: Pick<Metadata, 'exif' | 'xmpAsString'>, choices: DetailChoices): Details {
  const wanted = { camera: choices.keepCamera, place: choices.keepPlace, copyright: choices.keepCopyright };
  const found = readDetails(metadata.exif);
  const kept: Details = {};
  for (const directory of Object.keys(known) as Directory[]) {
    for (const { name, group } of known[directory].values()) {
      const value = found[directory]?.[name];
      if (wanted[group] && value) (kept[directory] ??= {})[name] = value;
    }
  }
  if (wanted.copyright) {
    const copyright = kept.IFD0?.Copyright ?? fromXmp(metadata.xmpAsString, 'rights');
    const artist = kept.IFD0?.Artist ?? fromXmp(metadata.xmpAsString, 'creator');
    if (copyright) (kept.IFD0 ??= {}).Copyright = copyright;
    if (artist) (kept.IFD0 ??= {}).Artist = artist;
  }
  return kept;
}

function degrees(value: string): number {
  return value.split(' ').reduce((total, part, index) => {
    const [top = 0, bottom = 1] = part.split('/').map(Number);
    return total + (bottom ? top / bottom : 0) / 60 ** index;
  }, 0);
}

function escapeXml(text: string): string {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
}

/** The same details as XMP, for TIFF, where sharp cannot write EXIF. */
function toXmp(details: Details): string {
  const { Copyright: copyright, Artist: artist, ...camera } = details.IFD0 ?? {};
  const properties: string[] = [];
  const add = (name: string, value: string) => { properties.push(`<${name}>${escapeXml(value)}</${name}>`); };
  for (const [directory, values] of [['IFD0', camera], ['IFD2', details.IFD2 ?? {}]] as const) {
    for (const { name, xmp } of known[directory].values()) {
      // XMP wants lists and flags in their own structure; the plain values are the ones people look at.
      const value = values[name];
      if (value && !value.includes('/0') && name !== 'Flash' && name !== 'LensSpecification' && name !== 'ISOSpeedRatings') {
        add(xmp, /DateTime/.test(name) ? value.replace(/^(\d+):(\d+):(\d+) /, '$1-$2-$3T') : value);
      }
    }
  }
  const iso = details.IFD2?.ISOSpeedRatings;
  if (iso) properties.push(`<exif:ISOSpeedRatings><rdf:Seq><rdf:li>${escapeXml(iso)}</rdf:li></rdf:Seq></exif:ISOSpeedRatings>`);
  for (const axis of ['Latitude', 'Longitude']) {
    const value = details.IFD3?.[`GPS${axis}`];
    const side = details.IFD3?.[`GPS${axis}Ref`];
    if (!value || !side) continue;
    const angle = degrees(value);
    add(`exif:GPS${axis}`, `${Math.floor(angle)},${((angle % 1) * 60).toFixed(6)}${side}`);
  }
  if (copyright) properties.push(`<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(copyright)}</rdf:li></rdf:Alt></dc:rights>`);
  if (artist) properties.push(`<dc:creator><rdf:Seq><rdf:li>${escapeXml(artist)}</rdf:li></rdf:Seq></dc:creator>`);
  return '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    + '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/"'
    + ` xmlns:exif="http://ns.adobe.com/exif/1.0/">${properties.join('')}</rdf:Description></rdf:RDF></x:xmpmeta>`;
}

/** Writes the chosen details. sharp strips everything else by itself. */
export function writeDetails(image: Sharp, details: Details, format: string): Sharp {
  if (!Object.keys(details).length) return image;
  if (format === 'tiff') return image.withXmp(toXmp(details));
  const exif = Object.fromEntries(Object.entries(details).map(([directory, values]) => [
    directory,
    // libvips drops the last " (...)" of a value as its own note, so give it one to drop.
    Object.fromEntries(Object.entries(values).map(([name, value]) => [name, `${value} (kept)`])),
  ]));
  return image.withExif(exif);
}
