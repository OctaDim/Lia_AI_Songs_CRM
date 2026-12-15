# Verify packaged resources before release

Use the project contract and release changes to identify required resources and their runtime paths independently of the build's file list.

In CI inspect those paths in the finished artifact after building. Verify expected content or behavior for changed resources. For generated files use the project's agreed verification of the generated result. Report missing or stale resources and block promotion even when the build completed.

Record the immutable identifier of the artifact that passed. Promote that artifact. Repeat the gate after every rebuild. Exercise omission, stale content and successful promotion of the exact checked artifact.
