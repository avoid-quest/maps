"""geo: links received from other apps."""

from qa.app import DIRECTIONS, SEARCH
from qa.scenario import scenario
from qa.ui import literal


@scenario("links.geo_point", "links", "A geo: point opens a pin with its coordinates and directions", launch=False)
def geo_point(ctx):
    ui, device = ctx.ui, ctx.device
    device.open_uri("geo:45.0703,7.6869")
    ui.wait_all(r".*45\.070300, 7\.686900.*", literal(DIRECTIONS), timeout=40)


@scenario("links.geo_labelled", "links", "A labelled geo: link opens the point itself; the sender's label is not trusted", launch=False)
def geo_labelled(ctx):
    ui, device = ctx.ui, ctx.device
    device.open_uri("geo:0,0?q=45.0703%2C7.6869(Piazza%20Castello)")
    ui.wait_all(literal("Punto sulla mappa"), r".*45\.070300, 7\.686900.*", literal(DIRECTIONS), timeout=40)
    ui.assert_absent(r".*Piazza Castello.*", "The untrusted label from the link was shown")


@scenario("links.geo_query", "links", "A geo: address query opens the search with that text and its result", launch=False)
def geo_query(ctx):
    ui, app, device = ctx.ui, ctx.app, ctx.device
    device.open_uri("geo:0,0?q=Via+Nizza+224")
    ui.wait(r"Via Nizza 224, Indirizzo, .*", timeout=40)
    field = ui.find(literal(SEARCH), editable=True)
    ctx.check(field and field.value == "Via Nizza 224", f"Search field shows {field.value if field else None!r}")
