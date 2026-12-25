/** Folders a system keeps for itself on every drive. They may not even be readable. */
const SYSTEM_FOLDER = /^(system volume information|\$recycle\.bin|recycler|\.trashes|\.trash-\d+|\.spotlight-v100|\.fseventsd|\.temporaryitems|\.documentrevisions-v100|\.android_secure)$/i;
/** Pictures cameras make of their videos. */
const THUMBNAILS = /(^|\/)(m4root\/thmbnl|misc\/thm)$/i;

const slashed = (file: string) => file.replaceAll("\\", "/");
const nameOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
/** Whether nothing in this folder is a person's: no photo is looked for in it, and none is missed. */
export function isHousekeepingFolder(folder: string): boolean {
  const file = slashed(folder);
  return SYSTEM_FOLDER.test(nameOf(file)) || THUMBNAILS.test(file);
}

const SYSTEM = /^(\._.*|\.ds_store|\.apdisk|\.volumeicon\.icns|\.metadata_never_index|\.com\.apple\.timemachine\..*|\.nomedia|\.lumaflux-copy-.*|thumbs\.db|desktop\.ini|autorun\.inf)$/i;
/** Print orders, lists and indexes of Canon, Nikon, Sony, Panasonic, AVCHD and GoPro. Other .mrk files hold a drone's positions. */
const CAMERA =
  /^(.*\.(ctg|bdm|mpl|cpi|tdt|tid)|autprint\.mrk|nc_fllst\.dat|nikon\d{3}\.dsc|sonycard\.ind|mediapro\.xml|status\.bin|database\.bin|avin\d+\.(bnp|inp|int)|prv\d+\.bin|leinfo\.sav|get_started_with_gopro\.url)$/i;

/** Whether nobody would miss this on a card. `file`: its path on the card. All that is not known counts as wanted. */
export function isHousekeeping(file: string): boolean {
  const name = nameOf(slashed(file));
  return isHousekeepingFolder(file) || SYSTEM.test(name) || CAMERA.test(name);
}
