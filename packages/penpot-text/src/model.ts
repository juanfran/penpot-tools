/**
 * Neutral text model: what a writer (markup parser, edit op, LLM tool) hands
 * to penpot-text, and what `readTextContent` gives back. Plain CSS-like
 * values; no Penpot ids required (fonts are resolved through the catalog).
 */
import type { Fill, Gradient, TextContent, Uuid } from '@penpot-tools/converter/types';

export type TextAlign = 'left' | 'center' | 'right' | 'justify';
export type TextDirection = 'ltr' | 'rtl';
export type VerticalAlign = 'top' | 'center' | 'bottom';
export type GrowType = 'auto-width' | 'auto-height' | 'fixed';
export type TextDecoration = 'none' | 'underline' | 'line-through';
export type TextTransform = 'none' | 'uppercase' | 'lowercase' | 'capitalize';

export interface TextFill {
  /** `#rrggbb`, `#rgb` or `#rrggbbaa` (alpha multiplies `opacity`). */
  color?: string;
  /** 0..1, default 1. */
  opacity?: number;
  gradient?: Gradient;
  /** Library color reference. */
  refId?: string;
  refFile?: string;
}

export interface TypographyRef {
  /** Library typography id (`typographyRefId`). */
  id: string;
  /** File that owns the typography (`typographyRefFile`). */
  fileId: string;
}

export interface TextStyle {
  /** CSS family or family list; resolved through the font catalog. */
  fontFamily?: string;
  fontWeight?: number | string;
  fontStyle?: 'normal' | 'italic';
  /**
   * Explicit Penpot font id / variant id. When set they are written as-is
   * (no catalog lookup) — this is what `readTextContent` returns so an edit
   * never changes the font of text it did not touch.
   */
  fontId?: string;
  fontVariantId?: string;
  /** px. */
  fontSize?: number;
  /** Unitless multiplier (Penpot has no px line-height). Paragraph-level in Penpot. */
  lineHeight?: number;
  /** px. */
  letterSpacing?: number;
  textDecoration?: TextDecoration;
  textTransform?: TextTransform;
  /** Shorthand for a single solid fill. Ignored when `fills` is set. */
  color?: string;
  fills?: TextFill[];
  typography?: TypographyRef | null;
}

export interface TextLeafModel {
  /** May contain `\n`: each one starts a new paragraph (Penpot's `<br>` semantics). */
  text: string;
  style?: TextStyle;
}

export interface TextParagraphModel {
  align?: TextAlign;
  direction?: TextDirection;
  /** Paragraph defaults; leaves override. `lineHeight` belongs here. */
  style?: TextStyle;
  leaves: TextLeafModel[];
}

/** Token names applied at shape level (`appliedTokens`), keyed by the neutral attribute. */
export interface TextTokenRefs {
  fontFamily?: string;
  fontSize?: string;
  fontWeight?: string;
  lineHeight?: string;
  letterSpacing?: string;
  textDecoration?: string;
  textTransform?: string;
  typography?: string;
  fill?: string;
}

export interface TextModel {
  paragraphs: TextParagraphModel[];
  verticalAlign?: VerticalAlign;
  growType?: GrowType;
  /** Defaults for every paragraph and leaf. */
  style?: TextStyle;
  tokens?: TextTokenRefs;
}

// ---------------------------------------------------------------------------
// Penpot output types: the converter's types plus the attributes it lacks
// (`fontVariantId`, `textDirection`). Assignable to the converter's
// `TextContent` (checked below), so a built tree can go straight into a shape.
// ---------------------------------------------------------------------------

export interface PenpotTextAttrs {
  fontId: string;
  fontFamily: string;
  fontVariantId: string;
  fontSize: string;
  fontWeight: string;
  fontStyle: string;
  letterSpacing: string;
  textDecoration: string;
  textTransform: string;
  fills: Fill[];
  typographyRefId?: Uuid | null;
  typographyRefFile?: Uuid | null;
}

export interface PenpotTextLeaf extends PenpotTextAttrs {
  text: string;
  key?: string;
  fills: Fill[];
}

export interface PenpotParagraph extends PenpotTextAttrs {
  type: 'paragraph';
  key?: string;
  textAlign: TextAlign;
  textDirection: TextDirection;
  lineHeight: string;
  fills: Fill[];
  children: [PenpotTextLeaf, ...PenpotTextLeaf[]];
}

export interface PenpotParagraphSet {
  type: 'paragraph-set';
  children: [PenpotParagraph, ...PenpotParagraph[]];
}

export interface PenpotTextContent {
  type: 'root';
  key?: string;
  verticalAlign: VerticalAlign;
  children: [PenpotParagraphSet];
}

// Compile-time check: our tree is a valid converter `TextContent`.
type Assert<T extends true> = T;
type _ContentIsConverterCompatible = Assert<PenpotTextContent extends TextContent ? true : false>;
