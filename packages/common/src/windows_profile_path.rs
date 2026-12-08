/// Whether `value` is an absolute Windows provider profile path: a drive path (`C:\Users\me\.claude`,
/// `C:/Users/me`) or a UNC share (`\\server\share\me`). It refuses control characters, `.` or `..` segments,
/// more than 4096 bytes, device namespaces (`\\?\`, `\\.\`) and a colon after the drive (alternate data streams).
pub fn valid_windows_profile_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    let rest = if bytes.len() > 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
    {
        &value[3..]
    } else if let Some(share) = value.strip_prefix("\\\\") {
        let mut parts = share.splitn(3, '\\');
        match (parts.next(), parts.next(), parts.next()) {
            (Some(server), Some(name), Some(rest))
                if !server.is_empty() && !name.is_empty() && !matches!(server, "?" | ".") =>
            {
                rest
            }
            _ => return false,
        }
    } else {
        return false;
    };
    !rest.is_empty()
        && value.len() <= 4096
        && !value.chars().any(char::is_control)
        && !rest.contains(':')
        && !rest
            .split(['\\', '/'])
            .any(|part| matches!(part, "." | ".."))
}
