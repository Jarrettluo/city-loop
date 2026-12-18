# ts-maps

The files in this directory (`area.ts`, `polygonClip.ts`, `validate.ts`, `loop.ts`,
`TerritoryStore.ts`) are vendored from **ts-maps v0.7.3**
(https://github.com/stacksjs/ts-maps), MIT License.

Copyright (c) Chris Breuer and contributors.

They are vendored rather than imported because ts-maps does not export its
`game` module through `package.json#exports`, so a deep import is not possible
from a published install. `emitter.ts` is a local replacement for its internal
`Evented` base class so the vendored code has no dependency on the map engine.
