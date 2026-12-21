//! Username rules. Mirrors src/features/identity/username.ts; the server is the
//! authority and re-checks everything.

pub const RESERVED: &[&str] = &[
    "sky",
    "skyapp",
    "admin",
    "administrator",
    "support",
    "help",
    "official",
    "security",
    "root",
    "system",
    "moderator",
    "mod",
    "staff",
    "team",
    "null",
    "undefined",
];

pub fn normalize(raw: &str) -> String {
    raw.trim().trim_start_matches('@').to_lowercase()
}

/// Ok(normalized) or Err(reason code).
pub fn validate(raw: &str) -> Result<String, &'static str> {
    let n = normalize(raw);
    if n.len() < 3 || n.len() > 20 {
        return Err("invalid_length");
    }
    if !n
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'_')
    {
        return Err("invalid_chars");
    }
    if !n.as_bytes()[0].is_ascii_lowercase() {
        return Err("invalid_start");
    }
    if n.ends_with(['.', '_']) {
        return Err("invalid_end");
    }
    if n.as_bytes()
        .windows(2)
        .any(|w| matches!(w[0], b'.' | b'_') && matches!(w[1], b'.' | b'_'))
    {
        return Err("invalid_double");
    }
    let bare: String = n.chars().filter(|c| *c != '.' && *c != '_').collect();
    if RESERVED.contains(&bare.as_str()) {
        return Err("reserved");
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn rules() {
        assert_eq!(validate(" @Mira.Moon "), Ok("mira.moon".into()));
        assert!(validate("ab").is_err());
        assert!(validate("a".repeat(21).as_str()).is_err());
        assert!(validate("1abc").is_err());
        assert!(validate("abc_").is_err());
        assert!(validate("a..b").is_err());
        assert!(validate("a._b").is_err());
        assert!(validate("ab-c").is_err());
        assert!(validate("añb").is_err());
        assert_eq!(validate("s.k.y"), Err("reserved"));
        assert_eq!(validate("ad_min"), Err("reserved"));
    }
}
