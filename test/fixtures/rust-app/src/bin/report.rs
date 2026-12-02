fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help") {
        println!("usage: report [--json]");
        return;
    }
    println!("0 orders");
}
