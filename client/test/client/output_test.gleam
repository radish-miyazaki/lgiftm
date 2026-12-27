import client/output

pub fn byte_size_test() {
  assert output.byte_size(<<1, 2, 3>>) == 3
}

pub fn empty_output_cannot_be_published_test() {
  assert output.can_publish(<<1>>)
  assert !output.can_publish(<<>>)
}
