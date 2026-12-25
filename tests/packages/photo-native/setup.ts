import { build, isBuilt } from "../../../packages/photo-native/build.mjs";

const needing = "tests/packages/photo-native/";

/** Compiles the photo engine before the tests, unless only tests of other things were asked for. */
export default function setup() {
  const asked = process.argv.filter((argument) => argument.startsWith("tests/"));
  if (asked.length > 0 && !asked.some((path) => path.startsWith("tests/packages/photo-") || needing.startsWith(path))) return;
  if (!isBuilt()) build();
}
