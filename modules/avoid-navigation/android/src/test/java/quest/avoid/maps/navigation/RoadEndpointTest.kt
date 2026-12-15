package quest.avoid.maps.navigation

import org.junit.Assert.assertEquals
import org.junit.Test

class RoadEndpointTest {
  private val from = Point(45.0621, 7.6782)
  private val to = Point(45.0712, 7.6857)

  @Test fun releaseBuildsRequestFossgis() {
    val origin = RoadRequestCoordinator.roadOrigin(null)
    assertEquals(
      "https://routing.openstreetmap.de/routed-foot/route/v1/driving/7.6782,45.0621;7.6857,45.0712?steps=true&overview=full&geometries=polyline6&alternatives=false",
      RoadRequestCoordinator.roadRouteUrl(origin, "walk", from, to),
    )
  }

  @Test fun qaBuildsRequestTheMockProviderPath() {
    assertEquals("http://10.0.2.2:8787/fossgis", RoadRequestCoordinator.roadOrigin("http://10.0.2.2:8787/"))
    assertEquals(
      "http://10.0.2.2:8787/fossgis/routed-car/route/v1/driving/7.6782,45.0621;7.6857,45.0712?steps=true&overview=full&geometries=polyline6&alternatives=false",
      RoadRequestCoordinator.roadRouteUrl(RoadRequestCoordinator.roadOrigin("http://10.0.2.2:8787"), "car", from, to),
    )
  }

  @Test fun malformedQaValuesKeepFossgis() {
    for (value in listOf("", "10.0.2.2:8787", "http://10.0.2.2:8787/path", "http://user@10.0.2.2")) {
      assertEquals(RoadRequestCoordinator.ROAD_ORIGIN, RoadRequestCoordinator.roadOrigin(value))
    }
  }
}
