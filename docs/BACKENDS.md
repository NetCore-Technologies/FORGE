# Language verification backends

FORGE uses language adapters to translate a repository's project manifests into a common verification plan. Each adapter is responsible for project detection and check selection. The shared execution coordinator is responsible for process lifecycle, timeouts, cancellation, output limits, retries and structured results.

The adapters are deliberately local and conservative. They do not install compilers, add dependencies, rewrite manifests or fetch tools. A project wrapper is preferred when present; otherwise the corresponding tool must already be available in the environment.

## Backend coverage

| Backend | Project detection | Quick profile | Standard profile | Release profile |
| --- | --- | --- | --- | --- |
| Python | `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements.txt` | Python AST syntax validation | Syntax validation and discovered pytest suite | Standard checks plus configured Ruff and mypy |
| Go | `go.mod` | `go test ./...` | Tests and `go vet ./...` | Tests with the race detector and Go vet |
| Rust | `Cargo.toml` | `cargo test --all-targets` | Tests and `cargo fmt --check` | Standard checks plus Clippy with warnings denied |
| Java / Maven | `pom.xml` | `mvn -B verify` or `mvnw` | Same project verification lifecycle | Same project verification lifecycle |
| Java / Gradle | Gradle build or settings file | `gradle check` or `gradlew` | Same project check lifecycle | Same project check lifecycle |
| Node.js | `package.json` without a declared `scripts.test`, plus conventional Node test files | Node's built-in `node --test` runner | Same built-in test runner | Same built-in test runner |

Java projects containing both Maven and Gradle manifests receive both corresponding checks. Windows projects use `mvnw.cmd` and `gradlew.bat` wrappers when present. Node.js projects with a declared `scripts.test` keep their package-managed test command; FORGE only auto-discovers built-in tests when no test script is declared. Discovery is bounded to 200 files and skips dependency, build and cache directories.

## Adapter contract

Adapters expose three pieces of information: a stable language identifier, the manifest names used for detection, and the checks they can schedule. Their planner functions return standard verification steps with:

- an adapter identifier and stable check name;
- an executable and argument vector, without shell interpolation by default;
- an explicit shell flag only for Windows command wrappers;
- a bounded per-step timeout.

The execution coordinator consumes the same plan shape regardless of language. That keeps cancellation, retries, evidence events and result handling consistent across otherwise unrelated toolchains.

## Safety and execution boundaries

Manifest inspection and planning do not execute project build scripts. Execution begins only when a verification profile is run. Commands run with the current user's operating-system permissions and can access the same files and credentials available to that user; FORGE does not provide a process sandbox.

FORGE does not automatically install missing toolchains or package dependencies. Missing commands are reported by the verification result instead of triggering an implicit download. Teams remain responsible for reviewing project wrappers and declared scripts before execution.

## Extending the backend layer

A new backend should be implemented as a focused module under `src/adapters/`, registered through `src/adapters/index.js`, and tested at both planner and execution boundaries. Tests should cover manifest detection, profile selection, wrapper precedence, argument vectors, platform-specific command handling and unsupported-project behaviour. Backend documentation and compatibility claims must reflect checks that CI actually executes.
