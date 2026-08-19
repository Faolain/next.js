# Development route-state model

This deterministic model is an executable description of the development
route-state machinery at the parent of this change. It replaces file watchers,
compiler work, and wall-clock timing with explicitly stepped actors, while
retaining the observable route collections, matching, request, and announcement
boundaries involved in this change.

Run it with:

```bash
node --test scripts/dev-route-state-model/model.test.mjs
```

The baseline tests distinguish normal behavior from reproduced defects.
`parent-observations.json` contains thirteen normalized scenario transcripts
captured from isolated, instrumented executions of the exact parent. The
conformance test requires the model to reproduce every transcript exactly.
Separately controlled tests cover partial, overlapping, failed, request-crossing,
and cross-producer schedules that ordinary file mutation cannot make
deterministic. Each later model commit changes one invariant and stays green
before the matching production and end-to-end change is introduced.

This revision also captures one published route generation for every
route-state decision in a request, including generated rewrites, exact and
dynamic matching, and the later public-file conflict check. Compiler readiness
remains separately owned. Turbopack route announcements now reconcile complete
Watchpack and committed-entrypoint generations: startup is silent, additions
wait for presence in both, removals wait for absence from both, and
single-producer transients emit nothing. The model is proof scaffolding, not
production architecture, and is removed at the end of the series.

## Coverage map

| Behavior | Model coverage | Existing end-to-end source |
| --- | --- | --- |
| App and Pages exact route add/remove/rename | exact route lifecycle tests | `route-change-refetch` |
| Dynamic route add/remove and static precedence | dynamic matching and precedence tests | `route-change-refetch` |
| Route groups use public route names | normalized grouped-route test | `route-change-refetch` |
| One notification per route-set change | announcement diff tests | `route-change-refetch` |
| Pages data route lifecycle | data request and stale-membership tests | `ondemand` plus parent probe |
| Static metadata route membership | metadata request test | metadata end-to-end suites |
| Public file and page conflict | public conflict tests | development router behavior plus parent probe |
| Generated interception rewrites | rewrite lifecycle tests | `hmr-intercept-routes` plus parent probe |
| Partial, overlapping, and failed scans | explicitly scheduled defect tests | instrumented parent probes |
| Turbopack compiler/discovery ordering | explicitly scheduled announcement tests | `route-change-refetch` plus parent probe |

Browser rendering, WebSocket transport, compilation output, and React refetch
mechanics remain end-to-end responsibilities; the model covers the route-state
decisions on which those behaviors depend.
