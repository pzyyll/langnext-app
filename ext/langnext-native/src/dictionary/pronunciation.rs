//! Normalizes Ogg Speex to a bounded local PCM WAV before native playback.

use std::io::Cursor;

use ogg::PacketReader;
use oxideav_speex::{SPEEX_MAGIC, SpeexHeader, SpeexStreamDecoder};

use super::{MAX_RESOURCE_BYTES, code};

// Valid dictionary speech packets are small. Bound work per decoder call and
// reserve space for the WAV container within the existing resource budget.
const MAX_SPEEX_PACKET_BYTES: usize = 2048;
const MAX_EXTRA_SPEEX_HEADERS: u32 = 8;
const WAV_HEADER_RESERVE_BYTES: u64 = 128;
const MAX_SPEEX_WAV_SAMPLES: u64 = (MAX_RESOURCE_BYTES - WAV_HEADER_RESERVE_BYTES) / 2;

pub(super) fn prepare_pronunciation(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    if !bytes.starts_with(b"OggS") {
        return Ok(bytes);
    }
    let mut packets = PacketReader::new(Cursor::new(bytes.as_slice()));
    let Ok(Some(first)) = packets.read_packet() else {
        return Ok(bytes);
    };
    if !first.data.starts_with(SPEEX_MAGIC) {
        return Ok(bytes);
    }

    let corrupt = || code::CORRUPT.to_owned();
    let header = SpeexHeader::parse(&first.data).map_err(|_| corrupt())?;
    let channels = match header.nb_channels {
        1 => 1,
        2 => 2,
        _ => return Err(corrupt()),
    };
    if header.extra_headers > MAX_EXTRA_SPEEX_HEADERS {
        return Err(code::LIMIT.to_owned());
    }
    let serial = first.stream_serial();
    // Ogg Speex places the comment packet after the identification packet.
    for _ in 0..=header.extra_headers {
        let packet = packets.read_packet_expected().map_err(|_| corrupt())?;
        if packet.stream_serial() != serial {
            return Err(corrupt());
        }
    }
    let mut decoder = SpeexStreamDecoder::for_header(&header).map_err(|_| corrupt())?;
    let mut wav = Vec::new();
    let mut writer = hound::WavWriter::new(
        Cursor::new(&mut wav),
        hound::WavSpec {
            channels,
            sample_rate: decoder.output_rate_hz(),
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .map_err(|_| corrupt())?;
    let mut samples_written = 0;
    while let Some(packet) = packets.read_packet().map_err(|_| corrupt())? {
        if packet.stream_serial() != serial {
            return Err(corrupt());
        }
        if packet.data.len() > MAX_SPEEX_PACKET_BYTES {
            return Err(code::LIMIT.to_owned());
        }
        let samples = if channels == 2 {
            decoder.decode_packet_stereo_i16(&packet.data)
        } else {
            decoder.decode_packet_pcm_i16(&packet.data)
        }
        .map_err(|_| corrupt())?;
        samples_written += samples.len() as u64;
        if samples_written > MAX_SPEEX_WAV_SAMPLES {
            return Err(code::LIMIT.to_owned());
        }
        for sample in samples {
            writer.write_sample(sample).map_err(|_| corrupt())?;
        }
    }
    if samples_written == 0 {
        return Err(corrupt());
    }
    writer.finalize().map_err(|_| corrupt())?;
    Ok(wav)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_speex_fixture_decodes_to_audible_pcm_for_the_full_recording() {
        let bytes = include_bytes!("../../tests/fixtures/mdict/format-speex.spx");
        let wav = prepare_pronunciation(bytes.to_vec()).expect("decode Ogg Speex");
        let mut reader = hound::WavReader::new(Cursor::new(wav)).expect("open decoded WAV");
        assert_eq!(reader.spec().sample_rate, 8000);
        assert_eq!(reader.spec().channels, 1);
        assert_eq!(reader.duration(), 20_800);
        let peak = reader
            .samples::<i16>()
            .map(|sample| sample.unwrap().unsigned_abs())
            .max();
        assert!(peak.is_some_and(|value| value > 100));
    }
}
