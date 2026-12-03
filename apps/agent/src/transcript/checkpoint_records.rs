use super::{Error, Result, TranscriptAgent, TranscriptPage};
use lazysh_common::record_checkpoint::RecordCheckpoint;

pub(super) fn receipt(
    offset: u64,
    limit: u8,
    token: Option<&str>,
) -> Result<Option<RecordCheckpoint>> {
    if !(1..=100).contains(&limit) {
        return Err(Error::InvalidArgument);
    }
    let receipt = token
        .map(|value| RecordCheckpoint::parse(value).ok_or(Error::InvalidArgument))
        .transpose()?;
    if receipt
        .as_ref()
        .map_or(offset != 0, |old| old.next_offset != offset)
    {
        return Err(Error::InvalidArgument);
    }
    Ok(receipt)
}

#[cfg(unix)]
pub(super) fn page(
    bytes: &[u8],
    source: String,
    offset: u64,
    limit: u8,
    old: Option<&RecordCheckpoint>,
    agent: TranscriptAgent,
    inline_images: bool,
) -> Result<TranscriptPage> {
    use sha2::{Digest, Sha256};
    if let Some(old) = old {
        if old.observed_length > bytes.len() as u64
            || format!(
                "{:x}",
                Sha256::digest(&bytes[..old.observed_length as usize])
            ) != old.prefix
        {
            return Err(Error::Device("TranscriptChanged"));
        }
    }
    super::record_boundary(bytes, offset)?;
    let mut page = super::read_records(
        &mut std::io::Cursor::new(&bytes[offset as usize..]),
        agent,
        offset,
        bytes.len() as u64,
        limit,
        inline_images,
    )?;
    page.checkpoint = Some(
        RecordCheckpoint {
            source,
            next_offset: page.next_offset,
            observed_length: bytes.len() as u64,
            prefix: format!("{:x}", Sha256::digest(bytes)),
        }
        .to_string(),
    );
    Ok(page)
}
