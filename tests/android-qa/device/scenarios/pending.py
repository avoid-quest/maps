"""Scenarios written down but not run yet, each with its reason (run them with --run-pending)."""

from qa.scenario import pending

pending("guidance.transit_follow", "guidance", "Segui viaggio: confirm boarding, alighting and arrival",
        "TODO: transit following has its own screen and confirmations; not covered by the road guidance pass yet.")
