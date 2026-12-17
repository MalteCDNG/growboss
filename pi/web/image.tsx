import type { ComponentProps } from 'react';

type Props = ComponentProps<'img'> & { fill?: boolean; priority?: boolean };

export default function Image({ fill, priority, style, ...props }: Props) {
  return (
    <img
      {...props}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      style={{
        ...(fill && { position: 'absolute', inset: 0, width: '100%', height: '100%' }),
        ...style,
      }}
    />
  );
}
