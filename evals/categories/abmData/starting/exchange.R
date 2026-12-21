# @setting@
#
# Exchange of a conserved holding between @nouns@.
#
# Run one simulation: Rscript model.R < request.json > answer.json
# request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
# answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}

suppressMessages(library(jsonlite))

DEFAULTS <- @defaults@

gini <- function(values) {
  xs <- sort(values)
  n <- length(xs)
  total <- sum(xs)
  if (total == 0) return(0)
  2 * sum(seq_len(n) * xs) / (n * total) - (n + 1) / n
}

run_model <- function(seed, stop_time, report_interval, params, want_individuals) {
  set.seed(seed)
  p <- modifyList(DEFAULTS, params)
  n <- as.integer(p[["@param:population@"]])
  amount <- as.numeric(p[["@param:amount@"]])
  holding <- rep(as.numeric(p[["@param:initial_holding@"]]), n)

  out_g <- c(); out_e <- c(); out_t <- c()
  record <- function() {
    out_g <<- c(out_g, gini(holding))
    out_e <<- c(out_e, sum(holding <= 0))
    top <- sort(holding, decreasing = TRUE)[seq_len(max(1, n %/% 10))]
    out_t <<- c(out_t, sum(top) / sum(holding))
  }

  record()
  for (t in seq_len(stop_time)) {
    for (i in sample.int(n)) {
      j <- sample.int(n - 1, 1)
      if (j >= i) j <- j + 1
      if (holding[i] >= amount) {
        holding[i] <- holding[i] - amount
        holding[j] <- holding[j] + amount
      }
    }
    if (t %% report_interval == 0) record()
  }

  outputs <- list()
  outputs[["@out:gini@"]] <- out_g
  outputs[["@out:empty_handed@"]] <- out_e
  outputs[["@out:top_tenth_share@"]] <- out_t
  answer <- list(outputs = outputs)
  if (want_individuals) {
    answer$individuals <- setNames(data.frame(seq_len(n) - 1, holding), c("id", "@state:holding@"))
  }
  answer
}

if (sys.nframe() == 0) {
  r <- fromJSON(file("stdin"), simplifyVector = TRUE)
  params <- if (is.null(r$parameters)) list() else r$parameters
  ind <- isTRUE(r$individuals)
  cat(toJSON(run_model(r$seed, r$stopTime, r$reportInterval, params, ind), auto_unbox = TRUE, digits = NA))
}
