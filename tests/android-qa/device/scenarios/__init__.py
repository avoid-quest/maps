"""The scenario catalogue, one module per area. Importing registers every scenario."""

from . import (  # noqa: F401
    launch, map, search, places, directions, location, reliability, transit, lifecycle, layout, appearance,
    links, history, guidance, personal, pending,
)
