/*
 * Copyright (C) 2026 Misha Nasledov <misha@nasledov.com>
 *
 * SPDX-License-Identifier: MIT
 */

export { accessible } from './a11y.mjs';
export { beforeAfter, type BeforeAfter, type BeforeAfterOptions, type ComparedView, type Place } from './before-after.mjs';
export { checks, type Checks } from './check.mjs';
export { dress, type Dressing } from './dress.mjs';
export { pageErrors } from './errors.mjs';
export { film, type Reel } from './film.mjs';
export { checkFlow, flows, type FlowCheck, type FlowCheckOptions, type FlowFinding, type FlowPicture, type Flows, type FlowsOptions } from './flows.mjs';
export { frames, steady, type FramesOptions, type Recorder } from './frames.mjs';
export { gif, type GifOptions } from './gif.mjs';
export { launch, until, type Launched, type LaunchOptions } from './launch.mjs';
export { layout, type Finding, type Ignore, type Kind, type Layout, type LayoutOptions } from './layout.mjs';
export { mutated } from './mutate.mjs';
export { sealed, type Seal, type SealOptions } from './sealed.mjs';
export { serve } from './serve.mjs';
export { shoot, type Accept, type Mask, type Shoot, type ShootOptions, type ShootPage, type ShotView } from './shoot.mjs';
export { spots, type SpotFinding, type SpotIgnore, type SpotKind, type Spots, type SpotsOptions } from './spots.mjs';
export { sweep, type Fault, type Sweep, type SweepOptions, type SweepPage, type SweepView } from './sweep.mjs';
export { taps, type Aim, type Answer, type Moment, type Outcome, type Tap, type Taps,
         type TapsOptions } from './taps.mjs';
