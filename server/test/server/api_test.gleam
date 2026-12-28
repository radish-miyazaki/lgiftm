import server/api

pub fn version_test() {
  assert api.route("GET", "/api/version") == api.Version
}

pub fn measure_test() {
  assert api.route("PUT", "/api/measure/i/a.gif") == api.Measure("/i/a.gif")
}

pub fn other_method_test() {
  assert api.route("POST", "/api/version") == api.NotFound
}

pub fn other_path_test() {
  assert api.route("GET", "/") == api.NotFound
  assert api.route("GET", "/api/version/") == api.NotFound
  assert api.route("GET", "/API/version") == api.NotFound
}
