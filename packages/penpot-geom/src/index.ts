export * from './types.ts';
export * from './matrix.ts';
export * from './rect.ts';
export * from './shape-geometry.ts';
export * from './path/types.ts';
export * from './path/parse.ts';
export * from './path/serialize.ts';
export * from './path/transform.ts';
export * from './path/bounds.ts';
export * from './bool.ts';
export * from './flex-shares.ts';
export { boolContent, type BoolContentReport } from './path/bool-content.ts';
export {
  boolShapeContent,
  pathShapeGeometry,
  shapePathContent,
  type PathShapeGeometry,
  type PathSourceShape,
  type ShapeLookup,
} from './path/shape-to-path.ts';
export {
  gradientCovers,
  gradientFromPage,
  gradientToPage,
  remapGradient,
  type GradientFrame,
  type PageGradient,
} from './gradient.ts';
export { svgToShapeSpecs } from './svg/to-specs.ts';
export type {
  CircleSpec,
  GroupSpec,
  PathSpec,
  RectSpec,
  ShapeSpec,
  SpecFill,
  SpecStroke,
  SpecStrokeProps,
  SpecSvgAttrs,
  SpecTokens,
  SvgToSpecsOptions,
  SvgToSpecsResult,
  TargetBox,
} from './svg/to-specs.ts';
export { parseCssColor, parsePaint, type Paint, type RgbaColor } from './svg/color.ts';
export { parseTransformAttr } from './svg/transform-attr.ts';
export { parseXml, type XmlElement, type XmlNode, type XmlText } from './svg/xml.ts';
