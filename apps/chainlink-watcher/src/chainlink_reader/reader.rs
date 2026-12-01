use std::env;

use crate::errors::WatcherError;
use chainlink_data_streams_report::{
    feed_id::ID,
    report::{v3::ReportDataV3, v9::ReportDataV9},
};
use chainlink_data_streams_sdk::{
    config::Config,
    stream::{Stream, WebSocketReport},
};
use chainlink_streams::{ReportData, ReportDataV3Ext, ReportDataV9Ext, ReportExt, ReportTimes};
use num_bigint::BigInt;
use tracing::{debug, info, warn};

pub struct ChainlinkWatcher {
    config: Config,
    verbose: bool,
}

impl ChainlinkWatcher {
    pub fn new(rest_url: &str, ws_url: &str, verbose: bool) -> Result<Self, WatcherError> {
        // Get API credentials from environment variables
        let api_key = env::var("API_KEY")
            .map_err(|_| WatcherError::ConfigError("API_KEY must be set".to_owned()))?;
        let api_secret = env::var("API_SECRET")
            .map_err(|_| WatcherError::ConfigError("API_SECRET must be set".to_owned()))?;

        // Initialize the configuration
        let config = Config::new(
            api_key,
            api_secret,
            rest_url.to_string(),
            ws_url.to_string(),
        )
        .build()
        .map_err(|err| WatcherError::ConfigError(err.to_string()))?;

        Ok(ChainlinkWatcher { config, verbose })
    }

    pub async fn run_loop<O: Fn(&[u8]) -> Result<(), WatcherError>>(
        &self,
        feed_ids: Vec<ID>,
        operation: O,
    ) -> Result<(), WatcherError> {
        // Create and initialize the stream
        let mut stream = Stream::new(&self.config, feed_ids)
            .await
            .map_err(|err| WatcherError::StreamError(err.to_string()))?;
        stream
            .listen()
            .await
            .map_err(|err| WatcherError::StreamError(err.to_string()))?;
        info!("WebSocket connection established. Listening for reports...");

        let mut previous_price = BigInt::new(num_bigint::Sign::NoSign, vec![0]);
        let mut previous_nav_date: u64 = 0;

        // Process incoming reports
        loop {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {
                    info!("Received shutdown signal");
                    stream.close().await.map_err(|e| WatcherError::StreamError(format!("Failed to close stream: {}", e)))?;
                    return Ok(());
                }
                result = stream.read() => {
                    match result {
                        Ok(response) => {
                            self.handle_raw_report(&mut previous_price, &mut previous_nav_date, response, &operation)?;
                        }
                        Err(e) => {
                            warn!("Error reading from stream: {:?}", e);
                        }
                    }
                    // Print stream stats
                    debug!(
                        "\n--- Stream Stats ---\n{:#?}\n\
                           --------------------------------------------------------------------------------------------------------------------------------------------",
                        stream.get_stats()
                    );
                }

            }
        }
    }

    fn handle_raw_report<O: Fn(&[u8]) -> Result<(), WatcherError>>(
        &self,
        previous_price: &mut BigInt,
        previous_nav_date: &mut u64,
        response: WebSocketReport,
        operation: &O,
    ) -> Result<(), WatcherError> {
        debug!("\nRaw report data: {:?}\n", response.report);

        let full_report = response
            .report
            .full_report_bytes()
            .map_err(WatcherError::DecodingError)?;
        match ReportData::decode(&full_report).map_err(WatcherError::DecodingError)? {
            ReportData::V3(report_data) => {
                if *previous_price != report_data.benchmark_price {
                    *previous_price = report_data.benchmark_price.clone();
                    if self.verbose {
                        print_v3_report(&response, &report_data)
                    }
                    operation(&full_report)?;
                }
            }
            ReportData::V9(report_data) => {
                if *previous_price != report_data.nav_per_share
                    || *previous_nav_date != report_data.nav_date
                {
                    *previous_price = report_data.nav_per_share.clone();
                    *previous_nav_date = report_data.nav_date;
                    if self.verbose {
                        print_v9_report(&response, &report_data)?
                    };
                    operation(&full_report)?;
                }
            }
        }
        Ok(())
    }
}

pub fn print_v3_report(response: &WebSocketReport, report_data: &ReportDataV3) {
    // Print decoded report details
    // NOTE: Adjust for your report and desired output
    info!(
        "\n--- Report Stream ID: {} ---\n\
                     ------------------------------------------\n\
                     Observations Timestamp : {}\n\
                     Price                  : {}\n\
                     Bid                    : {}\n\
                     Ask                    : {}\n\
                     Valid From Timestamp   : {}\n\
                     Expires At             : {}\n\
                     Link Fee               : {}\n\
                     Native Fee             : {}\n\
                     ------------------------------------------",
        response.report.feed_id.to_hex_string(),
        report_data.observed_at(),
        report_data.benchmark_price(),
        report_data.bid(),
        report_data.ask(),
        report_data.valid_from(),
        report_data.expires_at(),
        report_data.link_fee,
        report_data.native_fee
    );
}

pub fn print_v9_report(
    response: &WebSocketReport,
    report_data: &ReportDataV9,
) -> Result<(), WatcherError> {
    // Print decoded report details
    // NOTE: Adjust for your report and desired output
    info!(
        "\n--- Report Stream ID: {} ---\n\
                     ------------------------------------------\n\
                     Observations Timestamp : {}\n\
                     NAV per share          : {}\n\
                     AUM                    : {}\n\
                     NAV date               : {}\n\
                     Valid From Timestamp   : {}\n\
                     Expires At             : {}\n\
                     Link Fee               : {}\n\
                     Native Fee             : {}\n\
                     ------------------------------------------",
        response.report.feed_id.to_hex_string(),
        report_data.observed_at(),
        report_data.nav_per_share(),
        report_data.aum(),
        report_data
            .nav_date()
            .ok_or(WatcherError::TimeConversionError)?,
        report_data.valid_from(),
        report_data.expires_at(),
        report_data.link_fee,
        report_data.native_fee
    );

    Ok(())
}
