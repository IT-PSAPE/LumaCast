import {
  RenderPool,
  analyzePhoto,
  inspectImage,
  renderImage,
  type PhotoAnalysis,
  type Renderer,
} from '@lumacast/photo-imaging';
import {
  neutralRecipe,
  type ImageInfo,
  type LensProfile,
  type Recipe,
  type RenderOptions,
} from '@lumacast/photo-model';

const recipe: Recipe = neutralRecipe();
const profile: LensProfile | null = recipe.lensProfile;
const options: RenderOptions = {
  preview: true,
  maxDimension: 256,
  format: 'png',
};
const renderer: Renderer = renderImage;
const info: Promise<ImageInfo> = inspectImage('/tmp/photo.png');
const analysis: Promise<PhotoAnalysis> = analyzePhoto(
  renderer,
  '/tmp/photo.png',
  recipe,
);
const pool = new RenderPool(1);
void profile;
void options;
void info;
void analysis;
void pool.close();
