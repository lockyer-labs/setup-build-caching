//! sccache can cache library crates but not binaries, so the tests need a library.

pub fn fibonacci(n: u32) -> u64 {
    (0..n).fold((0, 1), |(a, b), _| (b, a + b)).0
}

#[cfg(test)]
mod tests {
    #[test]
    fn fibonacci() {
        assert_eq!(super::fibonacci(10), 55);
    }
}
