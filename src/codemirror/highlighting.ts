import {HighlightStyle} from '@codemirror/language';
import {tags} from '@lezer/highlight';

// Semantic author tokens and Lezer's lexical fallback use the same palette.
// Stable classes keep CSS variables responsive to light/dark/automatic themes.
export const sourceHighlightStyle=HighlightStyle.define([
  {tag:[tags.tagName,tags.angleBracket,tags.processingInstruction],class:'rhm-syntax-tag'},
  {tag:tags.attributeName,class:'rhm-syntax-attribute'},
  {tag:[tags.attributeValue,tags.string],class:'rhm-syntax-string'},
  {tag:tags.comment,class:'rhm-syntax-comment'},
  {tag:tags.monospace,class:'rhm-syntax-code'},
  {tag:[tags.heading,tags.emphasis,tags.strong,tags.strikethrough,tags.link,tags.url,tags.quote,tags.list,tags.contentSeparator,tags.meta],class:'rhm-syntax-markdown'},
]);
