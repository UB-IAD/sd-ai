# @setting@
#
# Relocation of two kinds of @nouns@ on a wrapping grid.
#
# Run one simulation: Rscript model.R < request.json > answer.json
# request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
# answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}

suppressMessages(library(jsonlite))

DEFAULTS <- @defaults@

NEIGHBOR_OFFSETS <- rbind(c(-1, -1), c(-1, 0), c(-1, 1), c(0, -1), c(0, 1), c(1, -1), c(1, 0), c(1, 1))

run_model <- function(seed, stop_time, report_interval, params, want_individuals) {
  set.seed(seed)
  p <- modifyList(DEFAULTS, params)
  w <- as.integer(p[["@param:width@"]])
  h <- as.integer(p[["@param:height@"]])
  count <- as.integer(p[["@param:individuals@"]])
  share_first <- as.numeric(p[["@param:share_first_kind@"]])
  tolerance <- as.numeric(p[["@param:tolerance@"]])

  # grid[x + 1, y + 1] holds the index of the one in that cell, or 0 when it is empty
  grid <- matrix(0L, w, h)
  cells <- sample.int(w * h, count)
  px <- (cells - 1) %% w
  py <- (cells - 1) %/% w
  grid[cbind(px + 1, py + 1)] <- seq_len(count)
  first_kind <- round(count * share_first)
  kind <- ifelse(seq_len(count) <= first_kind, "@value:kind:A@", "@value:kind:B@")

  neighbors <- function(i) {
    xs <- (px[i] + NEIGHBOR_OFFSETS[, 1]) %% w
    ys <- (py[i] + NEIGHBOR_OFFSETS[, 2]) %% h
    ids <- grid[cbind(xs + 1, ys + 1)]
    ids[ids > 0]
  }
  like_share <- function(i) {
    ns <- neighbors(i)
    if (length(ns) == 0) return(1)
    mean(kind[ns] == kind[i])
  }
  content <- function(i) like_share(i) >= tolerance

  out_d <- c(); out_s <- c(); out_m <- c()
  record <- function(moves) {
    out_d <<- c(out_d, sum(!vapply(seq_len(count), content, logical(1))))
    out_s <<- c(out_s, mean(vapply(seq_len(count), like_share, numeric(1))))
    out_m <<- c(out_m, moves)
  }

  record(0)
  for (t in seq_len(stop_time)) {
    moves <- 0
    for (i in sample.int(count)) {
      if (!content(i)) {
        empty <- which(grid == 0L)
        target <- empty[sample.int(length(empty), 1)]
        grid[px[i] + 1, py[i] + 1] <- 0L
        px[i] <- (target - 1) %% w
        py[i] <- (target - 1) %/% w
        grid[px[i] + 1, py[i] + 1] <- i
        moves <- moves + 1
      }
    }
    if (t %% report_interval == 0) record(moves)
  }

  outputs <- list()
  outputs[["@out:discontent@"]] <- out_d
  outputs[["@out:similarity@"]] <- out_s
  outputs[["@out:moves@"]] <- out_m
  answer <- list(outputs = outputs)
  if (want_individuals) {
    happy <- as.integer(vapply(seq_len(count), content, logical(1)))
    answer$individuals <- setNames(data.frame(seq_len(count) - 1, kind, happy), c("id", "@state:kind@", "@state:content@"))
  }
  answer
}

if (sys.nframe() == 0) {
  r <- fromJSON(file("stdin"), simplifyVector = TRUE)
  params <- if (is.null(r$parameters)) list() else r$parameters
  ind <- isTRUE(r$individuals)
  cat(toJSON(run_model(r$seed, r$stopTime, r$reportInterval, params, ind), auto_unbox = TRUE, digits = NA))
}
