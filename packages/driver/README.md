# @qarth/driver

Interface only. There is no implementation in v0.0.01 and adding one is not a
tidy-up — it is a decision that has not been taken.

## Why it exists with nothing in it

The boundary is the product of the package, not the code behind it. Nothing
platform-shaped may appear anywhere else in the repository:

> "Click the checkout button" is a driver concern.
> "Reaches checkout state" is a graph concern.

An unreferenced interface package is a comment, so [`@qarth/cli`](../cli)
registers `NotImplementedDriver` at startup. That keeps `Goal -> Trace`
type-exercised on every run and makes the absence of browser vocabulary
elsewhere provable rather than asserted.

## The field that matters

`Trace.replayable`. The architecture rests on nondeterministic authoring feeding
deterministic execution — an exploratory run that cannot be frozen into a replay
leaves the regression loop with nothing to run, and §03 of the governing design
document has to be re-derived.

Any proposed driver should be evaluated on that question first.

## What it must not do

- No browser, protocol, or transport types in the public surface.
- No dependency on any stage package.
- Do not implement `pursue()` here to "unblock" something. If a stage needs a
  driver at M01–M06, that stage is scheduled wrong.
