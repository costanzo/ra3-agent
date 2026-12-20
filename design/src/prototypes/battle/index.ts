import { lazy } from 'react';
import type { Prototype } from '@/studio/route';
import { scenes } from './model';

export default {
  id: 'battle',
  label: '对局',
  versions: [
    { id: 'map', label: '地图优先' },
    { id: 'units', label: '部队优先' },
  ],
  scenes,
  Preview: lazy(() => import('./Preview')),
} as const satisfies Prototype;
