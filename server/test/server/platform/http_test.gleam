import gleam/json
import server/platform/http.{Reply}

pub fn reply_test() {
  assert http.reply(204)
    == Reply(
      status: 204,
      headers: [
        #("cache-control", "no-store"),
        #("x-content-type-options", "nosniff"),
      ],
      body: "",
    )
}

pub fn json_reply_test() {
  let reply = http.json_reply(json.object([#("name", json.string("\""))]))
  assert reply.status == 200
  assert reply.body == "{\"name\":\"\\\"\"}"
  assert reply.headers
    == [
      #("cache-control", "no-store"),
      #("x-content-type-options", "nosniff"),
      #("content-type", "application/json"),
    ]
}

pub fn cookies_test() {
  let reply =
    Reply(status: 200, headers: [], body: "")
    |> http.clear_cookie("a")
    |> http.set_cookie("b", "1", seconds: 60)
  assert reply.headers
    == [
      #("set-cookie", "a=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax"),
      #("set-cookie", "b=1; Path=/; Max-Age=60; Secure; HttpOnly; SameSite=Lax"),
    ]
}

pub fn to_network_test() {
  assert http.to_network("192.0.2.1") == "192.0.2.1"
  assert http.to_network("2001:db8:1:2:3:4:5:6") == "2001:db8:1:2"
  assert http.to_network("2001:db8:1:2::1") == "2001:db8:1:2"
  // 省いた 0 を戻してから比べる
  assert http.to_network("2001:db8::1") == "2001:db8:0:0"
  assert http.to_network("2001:db8::1:2:3:4:5") == "2001:db8:0:1"
  assert http.to_network("2001::") == "2001:0:0:0"
  assert http.to_network("::1") == "0:0:0:0"
  assert http.to_network("") == ""
}

pub fn to_form_test() {
  assert http.to_form([#("a", "1 &="), #("b", "あ"), #("a", "")])
    == "a=1+%26%3D&b=%E3%81%82&a="
}
