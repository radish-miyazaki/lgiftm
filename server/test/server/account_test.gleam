import server/account.{Refused, UnexpectedResponse}

pub fn token_test() {
  assert account.parse_token(
      "{\"access_token\":\"token\",\"scope\":\"\",\"token_type\":\"bearer\"}",
    )
    == Ok("token")
}

pub fn expiring_token_test() {
  assert account.parse_token(
      "{\"access_token\":\"token\",\"expires_in\":28800,\"refresh_token\":\"refresh\",\"refresh_token_expires_in\":15897600,\"scope\":\"\",\"token_type\":\"bearer\"}",
    )
    == Ok("token")
}

pub fn refused_token_test() {
  assert account.parse_token("{\"error\":\"bad_verification_code\"}")
    == Error(Refused(reason: "bad_verification_code"))
}

pub fn unexpected_token_test() {
  assert account.parse_token("") == Error(UnexpectedResponse)
  assert account.parse_token("access_token=token") == Error(UnexpectedResponse)
  assert account.parse_token("null") == Error(UnexpectedResponse)
  assert account.parse_token("{}") == Error(UnexpectedResponse)
  assert account.parse_token("{\"access_token\":1}")
    == Error(UnexpectedResponse)
}

pub fn id_test() {
  assert account.parse_id("{\"login\":\"name\",\"id\":7}") == Ok(7)
}

pub fn unexpected_id_test() {
  assert account.parse_id("<html>") == Error(UnexpectedResponse)
  assert account.parse_id("{}") == Error(UnexpectedResponse)
  assert account.parse_id("{\"id\":\"7\"}") == Error(UnexpectedResponse)
  assert account.parse_id("{\"id\":7.5}") == Error(UnexpectedResponse)
}
