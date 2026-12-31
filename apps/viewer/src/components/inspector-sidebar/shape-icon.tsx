import { Circle, Frame, GitMerge, Image, Layers, Minus, Square, Star, Type } from 'lucide-react';

export function shapeIcon(type: string, size = 14) {
  const cls = 'shrink-0 text-gray-400';
  switch (type) {
    case 'frame':
      return <Frame size={size} className={cls} />;
    case 'group':
      return <Layers size={size} className={cls} />;
    case 'rect':
      return <Square size={size} className={cls} />;
    case 'circle':
      return <Circle size={size} className={cls} />;
    case 'text':
      return <Type size={size} className={cls} />;
    case 'image':
      return <Image size={size} className={cls} />;
    case 'path':
      return <Minus size={size} className={cls} />;
    case 'bool':
      return <GitMerge size={size} className={cls} />;
    case 'svg-raw':
      return <Star size={size} className={cls} />;
    default:
      return <Square size={size} className={cls} />;
  }
}
