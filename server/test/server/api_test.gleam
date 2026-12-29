import server/api

pub fn route_test() {
  assert api.route("GET", "/api/version") == api.ShowVersion
  assert api.route("POST", "/api/auth/login") == api.StartLogin
  assert api.route("GET", "/api/auth/callback") == api.FinishLogin
  assert api.route("POST", "/api/auth/logout") == api.LogOut
  assert api.route("GET", "/api/auth/session") == api.ShowSession
  assert api.route("GET", "/api/images") == api.ListImages
  assert api.route("POST", "/api/images") == api.PublishImage
  assert api.route("DELETE", "/api/images/abc") == api.DeleteImage(id: "abc")
}

pub fn sender_test() {
  let screen = api.Screen(content_type: "application/json")
  assert api.sender(api.StartLogin) == screen
  assert api.sender(api.LogOut) == screen
  assert api.sender(api.DeleteImage(id: "abc")) == screen
  assert api.sender(api.PublishImage) == api.Screen(content_type: "image/gif")
  assert api.sender(api.FinishLogin) == api.Anyone
  assert api.sender(api.ShowVersion) == api.Anyone
  assert api.sender(api.ShowSession) == api.Anyone
  assert api.sender(api.ListImages) == api.Anyone
  assert api.sender(api.NotFound) == api.Anyone
}

pub fn other_method_test() {
  assert api.route("POST", "/api/version") == api.NotFound
  assert api.route("GET", "/api/auth/login") == api.NotFound
  assert api.route("POST", "/api/auth/callback") == api.NotFound
  assert api.route("HEAD", "/api/auth/callback") == api.NotFound
  assert api.route("GET", "/api/auth/logout") == api.NotFound
  assert api.route("POST", "/api/auth/session") == api.NotFound
  assert api.route("HEAD", "/api/images") == api.NotFound
  assert api.route("PUT", "/api/images") == api.NotFound
  assert api.route("DELETE", "/api/images") == api.NotFound
  assert api.route("GET", "/api/images/abc") == api.NotFound
  assert api.route("POST", "/api/images/abc") == api.NotFound
}

pub fn other_path_test() {
  assert api.route("GET", "/") == api.NotFound
  assert api.route("GET", "/api/version/") == api.NotFound
  assert api.route("GET", "/API/version") == api.NotFound
  assert api.route("GET", "/api/auth/callback/") == api.NotFound
  assert api.route("GET", "//api/auth/callback") == api.NotFound
  assert api.route("PUT", "/api/measure/i/a.gif") == api.NotFound
}
