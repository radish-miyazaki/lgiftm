import server/platform/d1.{BatchFailed, UnexpectedRows}

pub fn describe_test() {
  assert d1.describe(BatchFailed(reason: "D1_ERROR")) == "D1_ERROR"
  assert d1.describe(UnexpectedRows) == "D1 の行の形が違う"
}
