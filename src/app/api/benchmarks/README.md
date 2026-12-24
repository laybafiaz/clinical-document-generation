# benchmarks

Administrator benchmark API. GET accepts trigger, run, arm, date and SME slice filters. Missing project or dataset returns `configured:false`. Query failures return a typed unavailable state. Responses are private and are never cached publicly.
